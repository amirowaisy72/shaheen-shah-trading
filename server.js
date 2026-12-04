'use strict';
/**
 * Shaheen Shah Trading Ltd — corporate website + admin SMS dashboard.
 *
 * Plain Node.js + Express, no build step.
 *   npm install && npm start        (PORT env, default 3000)
 *
 * Public pages:  /  /about  /services  /contact  /privacy  /terms
 * Public APIs:   POST /api/consent, POST /api/contact
 * Admin:         /admin (password login, signed session cookie)
 *                POST /api/admin/send-sms, GET /api/admin/data
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const store = require('./lib/store');

/* ------------------------------------------------------------------ env */
function loadDotEnv() {
  const file = path.join(__dirname, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
loadDotEnv();

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'shaheentrading';
const PAKSENDER_API_KEY = (process.env.PAKSENDER_API_KEY || '').trim();
const PAKSENDER_URL = 'https://paksender.com/api/v1/messages/send-sms';

/** The Pak Sender API key saved from the admin dashboard (stored server-side
 *  in the settings collection; the latest record wins). Falls back to the
 *  PAKSENDER_API_KEY environment variable when nothing is saved. The full
 *  key is never sent to the browser — only a masked tail. */
async function getPakSenderKey() {
  try {
    const rows = await store.readAll('settings');
    const rec = [...rows].reverse().find((r) => r && r.id === 'paksender');
    if (rec && rec.apiKey) return String(rec.apiKey);
  } catch { /* fall through to the environment variable */ }
  return PAKSENDER_API_KEY || '';
}

function maskKey(key) {
  if (!key) return '';
  return '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022' + String(key).slice(-4);
}


/** The brand Sender ID messages are sent from (saved from the admin
 *  dashboard in the settings collection; the latest record wins).
 *  Defaults to the owner's brand, 8O7O. It is passed to Pak Sender as
 *  sender_id; without it Pak Sender delivers from its default short
 *  code (8456) instead of the brand. */
const DEFAULT_SENDER_ID = '8O7O';
async function getSenderId() {
  try {
    const rows = await store.readAll('settings');
    const rec = [...rows].reverse().find((r) => r && r.id === 'senderid');
    if (rec && rec.senderId) return String(rec.senderId);
  } catch { /* fall through to the default brand */ }
  return DEFAULT_SENDER_ID;
}

/** The exact consent wording shown on the homepage (versioned). */
const CONSENT_VERSION = 'v1';
const CONSENT_TEXT =
  'I agree to receive SMS messages from Shaheen Shah Trading Ltd about offers, ' +
  'updates and my enquiries. I understand I can opt out at any time.';

/* ------------------------------------------------------- session secret */
function sessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  // Local fallback only: persist a generated secret next to the data files.
  // On Vercel the filesystem is read-only/ephemeral, so SESSION_SECRET must
  // be set as an environment variable there (see README).
  const file = path.join(store.DATA_DIR, '.session-secret');
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    const secret = crypto.randomBytes(32).toString('hex');
    try {
      fs.writeFileSync(file, secret, { mode: 0o600 });
    } catch {
      console.warn('Warning: SESSION_SECRET is not set and the data directory is not writable — using an ephemeral session secret for this process. Set SESSION_SECRET in the environment.');
    }
    return secret;
  }
}
const SESSION_SECRET = sessionSecret();
const SESSION_COOKIE = 'sst_admin';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours

function signSession() {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + SESSION_TTL_MS })).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function validSession(token) {
  if (!token || typeof token !== 'string') return false;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return false;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')).exp > Date.now();
  } catch {
    return false;
  }
}

function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function isAuthed(req) {
  return validSession(parseCookies(req)[SESSION_COOKIE]);
}

function requireAuth(req, res, next) {
  if (isAuthed(req)) return next();
  return res.status(401).json({ ok: false, error: 'Not signed in.' });
}

/* --------------------------------------------------------- login guard */
const loginAttempts = new Map(); // ip -> { fails, lockedUntil }
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;

function loginLocked(ip) {
  const rec = loginAttempts.get(ip);
  return rec && rec.lockedUntil > Date.now();
}

function noteLoginFail(ip) {
  const rec = loginAttempts.get(ip) || { fails: 0, lockedUntil: 0 };
  rec.fails += 1;
  if (rec.fails >= MAX_FAILS) {
    rec.lockedUntil = Date.now() + LOCK_MS;
    rec.fails = 0;
  }
  loginAttempts.set(ip, rec);
}

function passwordMatches(candidate) {
  const a = crypto.createHash('sha256').update(String(candidate || '')).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}

/* -------------------------------------------------------------- layout */
const VIEWS = path.join(__dirname, 'views');

function navLink(href, label, active) {
  return `<a href="${href}"${active === href ? ' class="active"' : ''}>${label}</a>`;
}

function layout({ title, description, active, content, bodyClass = '' }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title} | Shaheen Shah Trading Ltd</title>
<meta name="description" content="${description}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600;700;800&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/css/style.css">
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0a1628"/><text x="32" y="42" font-family="Georgia,serif" font-size="28" font-weight="700" fill="#c9a24b" text-anchor="middle">S</text></svg>')}">
</head>
<body class="${bodyClass}">
<header class="site-header" id="siteHeader">
  <div class="container header-inner">
    <a class="brand" href="/" aria-label="Shaheen Shah Trading Ltd — home">
      <span class="brand-mark">S</span>
      <span class="brand-text">Shaheen Shah<em>Trading Ltd</em></span>
    </a>
    <button class="nav-toggle" id="navToggle" aria-label="Open menu" aria-expanded="false">
      <span></span><span></span><span></span>
    </button>
    <nav class="main-nav" id="mainNav">
      ${navLink('/', 'Home', active)}
      ${navLink('/about', 'About', active)}
      ${navLink('/services', 'Services', active)}
      ${navLink('/contact', 'Contact', active)}
      <a class="nav-cta" href="/#sms-updates">Get SMS Updates</a>
    </nav>
  </div>
</header>
<main>
${content}
</main>
<footer class="site-footer">
  <div class="container footer-grid">
    <div class="footer-col footer-brand">
      <a class="brand" href="/">
        <span class="brand-mark">S</span>
        <span class="brand-text">Shaheen Shah<em>Trading Ltd</em></span>
      </a>
      <p>UK-based wholesale and e-commerce trading company, specialising in sourcing and distributing consumer products through online retail channels.</p>
      <p class="footer-reg">Registered in England &amp; Wales<br>Company No. 17228021</p>
    </div>
    <div class="footer-col">
      <h4>Explore</h4>
      <a href="/">Home</a>
      <a href="/about">About Us</a>
      <a href="/services">Services</a>
      <a href="/contact">Contact</a>
    </div>
    <div class="footer-col">
      <h4>Services</h4>
      <a href="/services#wholesale">Wholesale Distribution</a>
      <a href="/services#sourcing">Product Sourcing</a>
      <a href="/services#ecommerce">E-Commerce Operations</a>
      <a href="/#sms-updates">SMS Updates</a>
    </div>
    <div class="footer-col">
      <h4>Legal</h4>
      <a href="/privacy">Privacy Policy</a>
      <a href="/terms">Terms &amp; Conditions</a>
      <p class="footer-note">Trusted partner for wholesalers, distributors and online retailers across the UK &amp; EU.</p>
    </div>
  </div>
  <div class="footer-bottom">
    <div class="container footer-bottom-inner">
      <span>© <span id="year">2026</span> Shaheen Shah Trading Ltd. All rights reserved.</span>
      <span class="footer-bottom-reg">SHAHEEN SHAH TRADING LTD · Company No. 17228021</span>
    </div>
  </div>
</footer>
<script src="/js/main.js"></script>
</body>
</html>`;
}

function view(res, file, opts) {
  const content = fs.readFileSync(path.join(VIEWS, file), 'utf8');
  res.type('html').send(layout({ ...opts, content }));
}

/* ---------------------------------------------------------- validation */
function normalisePhone(raw) {
  if (!raw) return null;
  let p = String(raw).replace(/[\s\-()]/g, '');
  if (/^03\d{9}$/.test(p)) p = '+92' + p.slice(1);            // 03XX-XXXXXXX
  else if (/^923\d{9}$/.test(p)) p = '+' + p;                  // 923XX-XXXXXXX
  if (/^\+923\d{9}$/.test(p)) return p;                        // +923XX-XXXXXXX
  if (/^\+\d{10,15}$/.test(p)) return p;                       // other intl.
  return null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/* ---------------------------------------------------------------- app */
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  });
  next();
});
app.use(express.json({ limit: '32kb' }));
app.use(express.urlencoded({ extended: false, limit: '32kb' }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));

/* --------------------------------------------------------- public pages */
app.get('/', (req, res) => view(res, 'home.html', {
  title: 'UK Wholesale & E-Commerce Trading Company',
  description: 'Shaheen Shah Trading Ltd — UK-based wholesale and e-commerce company specialising in sourcing and distributing consumer products through online retail channels.',
  active: '/',
}));
app.get('/about', (req, res) => view(res, 'about.html', {
  title: 'About Us',
  description: 'About Shaheen Shah Trading Ltd — a professional UK registered limited company (No. 17228021) dedicated to sourcing, distribution and e-commerce growth.',
  active: '/about',
}));
app.get('/services', (req, res) => view(res, 'services.html', {
  title: 'Services — Wholesale, Sourcing & E-Commerce',
  description: 'Wholesale distribution, product sourcing and e-commerce operations for B2B partners across the UK & EU.',
  active: '/services',
}));
app.get('/contact', (req, res) => view(res, 'contact.html', {
  title: 'Contact Us',
  description: 'Get in touch with Shaheen Shah Trading Ltd for wholesale, sourcing and e-commerce enquiries.',
  active: '/contact',
}));
app.get('/privacy', (req, res) => view(res, 'privacy.html', {
  title: 'Privacy Policy',
  description: 'How Shaheen Shah Trading Ltd collects, uses and protects your personal data, including SMS communications.',
  active: '',
}));
app.get('/terms', (req, res) => view(res, 'terms.html', {
  title: 'Terms & Conditions',
  description: 'Terms and conditions for using the Shaheen Shah Trading Ltd website and services.',
  active: '',
}));

/* ---------------------------------------------------------- public APIs */
app.post('/api/consent', async (req, res) => {
  const { name, phone, consent } = req.body || {};
  const cleanName = String(name || '').trim();
  const normalised = normalisePhone(phone);
  if (cleanName.length < 2) {
    return res.status(400).json({ ok: false, error: 'Please enter your full name.' });
  }
  if (!normalised) {
    return res.status(400).json({ ok: false, error: 'Please enter a valid mobile number, e.g. 03XX-XXXXXXX or +92 3XX XXXXXXX.' });
  }
  if (consent !== true) {
    return res.status(400).json({ ok: false, error: 'Please tick the consent box so we know you are happy to receive SMS from us.' });
  }
  const record = {
    id: crypto.randomUUID(),
    name: cleanName,
    phone: normalised,
    phoneAsEntered: String(phone).trim(),
    consent: true,
    consentText: CONSENT_TEXT,
    consentVersion: CONSENT_VERSION,
    timestamp: new Date().toISOString(),
    userAgent: String(req.headers['user-agent'] || '').slice(0, 300),
  };
  await store.append('consents', record);
  return res.json({ ok: true, message: 'Thank you — you are subscribed to SMS updates from Shaheen Shah Trading Ltd.' });
});

app.post('/api/contact', async (req, res) => {
  const { name, email, message } = req.body || {};
  const cleanName = String(name || '').trim();
  const cleanEmail = String(email || '').trim();
  const cleanMessage = String(message || '').trim();
  if (cleanName.length < 2) return res.status(400).json({ ok: false, error: 'Please enter your name.' });
  if (!EMAIL_RE.test(cleanEmail)) return res.status(400).json({ ok: false, error: 'Please enter a valid email address.' });
  if (cleanMessage.length < 5) return res.status(400).json({ ok: false, error: 'Please write a short message.' });
  await store.append('enquiries', {
    id: crypto.randomUUID(),
    name: cleanName,
    email: cleanEmail,
    message: cleanMessage.slice(0, 4000),
    timestamp: new Date().toISOString(),
    userAgent: String(req.headers['user-agent'] || '').slice(0, 300),
  });
  return res.json({ ok: true, message: 'Thank you — your enquiry has been received. We will reply shortly.' });
});

/* ---------------------------------------------------------------- admin */
app.get('/admin', (req, res) => {
  if (isAuthed(req)) {
    const content = fs.readFileSync(path.join(VIEWS, 'admin.html'), 'utf8');
    return res.type('html').send(adminShell('Dashboard', content, '<script src="/js/admin.js"></script>'));
  }
  const error = req.query.error ? '<p class="form-error">Incorrect password. Please try again.</p>' : '';
  const locked = req.query.locked ? '<p class="form-error">Too many failed attempts. Please wait 15 minutes and try again.</p>' : '';
  const content = fs.readFileSync(path.join(VIEWS, 'admin-login.html'), 'utf8')
    .replace('<!--ERROR-->', locked || error);
  return res.type('html').send(adminShell('Admin Sign In', content, ''));
});

function adminShell(title, content, scripts) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${title} | Shaheen Shah Trading Ltd</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600;700;800&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/css/style.css">
<link rel="stylesheet" href="/css/admin.css">
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0a1628"/><text x="32" y="42" font-family="Georgia,serif" font-size="28" font-weight="700" fill="#c9a24b" text-anchor="middle">S</text></svg>')}">
</head>
<body class="admin-body">
${content}
${scripts}
</body>
</html>`;
}

app.post('/admin/login', (req, res) => {
  const ip = req.ip || 'unknown';
  if (loginLocked(ip)) return res.redirect('/admin?locked=1');
  if (passwordMatches(req.body && req.body.password)) {
    loginAttempts.delete(ip);
    res.setHeader('Set-Cookie',
      `${SESSION_COOKIE}=${signSession()}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_TTL_MS / 1000}`);
    return res.redirect('/admin');
  }
  noteLoginFail(ip);
  return res.redirect('/admin?error=1');
});

app.post('/admin/logout', (req, res) => {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`);
  return res.redirect('/admin');
});

app.get('/api/admin/data', requireAuth, async (req, res) => {
  const apiKey = await getPakSenderKey();
  const senderId = await getSenderId();
  const [consents, enquiries, sent] = await Promise.all([
    store.readAll('consents'),
    store.readAll('enquiries'),
    store.readAll('sent'),
  ]);
  const newestFirst = (rows) => [...rows].reverse();
  res.json({
    ok: true,
    smsConfigured: Boolean(apiKey),
    paksenderKeyMasked: maskKey(apiKey),
    senderId,
    stats: {
      consents: consents.length,
      enquiries: enquiries.length,
      sent: sent.length,
      delivered: sent.filter((s) => s.apiStatus >= 200 && s.apiStatus < 300).length,
    },
    consents: newestFirst(consents),
    enquiries: newestFirst(enquiries),
    sent: newestFirst(sent),
  });
});

/* ------------------------------------------- Pak Sender API key (dashboard) */
app.get('/api/admin/paksender', requireAuth, async (req, res) => {
  const key = await getPakSenderKey();
  res.json({ ok: true, configured: Boolean(key), masked: maskKey(key) });
});

app.post('/api/admin/paksender', requireAuth, async (req, res) => {
  const apiKey = String((req.body || {}).apiKey || '').trim();
  if (apiKey.length < 10) {
    return res.status(400).json({ ok: false, error: 'Please paste a valid Pak Sender API key.' });
  }
  await store.append('settings', { id: 'paksender', apiKey, updatedAt: new Date().toISOString() });
  res.json({ ok: true, configured: true, masked: maskKey(apiKey) });
});

app.post('/api/admin/paksender/remove', requireAuth, async (req, res) => {
  await store.append('settings', { id: 'paksender', apiKey: '', updatedAt: new Date().toISOString() });
  res.json({ ok: true, configured: false, masked: '' });
});

/* --------------------------------------------- Brand Sender ID (dashboard) */
app.get('/api/admin/sender', requireAuth, async (req, res) => {
  res.json({ ok: true, senderId: await getSenderId() });
});

app.post('/api/admin/sender', requireAuth, async (req, res) => {
  const senderId = String((req.body || {}).senderId || '').trim();
  if (!/^[A-Za-z0-9]{1,20}$/.test(senderId)) {
    return res.status(400).json({ ok: false, error: 'Sender ID must be 1-20 letters or numbers, with no spaces.' });
  }
  await store.append('settings', { id: 'senderid', senderId, updatedAt: new Date().toISOString() });
  res.json({ ok: true, senderId });
});

app.post('/api/admin/send-sms', requireAuth, async (req, res) => {
  const { to, message } = req.body || {};
  const normalised = normalisePhone(to);
  const text = String(message || '').trim();
  if (!normalised) return res.status(400).json({ ok: false, error: 'Please enter a valid receiver number, e.g. 03XX-XXXXXXX or +92 3XX XXXXXXX.' });
  if (!text) return res.status(400).json({ ok: false, error: 'Please write a message.' });
  if (text.length > 1600) return res.status(400).json({ ok: false, error: 'Message is too long (max 1600 characters).' });

  const apiKey = await getPakSenderKey();
  if (!apiKey) {
    return res.status(503).json({
      ok: false,
      configured: false,
      error: 'API key not configured. Add your Pak Sender API key in the "Pak Sender API Key" section of this dashboard to enable SMS sending.',
    });
  }

  const senderId = await getSenderId();

  let apiStatus = 'network_error';
  let apiResponse = null;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    const resp = await fetch(PAKSENDER_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ receiver_number: normalised, message: text, sender_id: senderId }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    apiStatus = resp.status;
    const raw = await resp.text();
    try { apiResponse = JSON.parse(raw); } catch { apiResponse = raw.slice(0, 1000); }
  } catch (err) {
    apiResponse = { error: err.name === 'AbortError' ? 'Request to Pak Sender timed out.' : String(err.message || err) };
  }

  const entry = {
    id: crypto.randomUUID(),
    to: normalised,
    message: text,
    senderId,
    at: new Date().toISOString(),
    apiStatus,
    apiResponse,
  };
  await store.append('sent', entry);

  const ok = typeof apiStatus === 'number' && apiStatus >= 200 && apiStatus < 300;
  return res.status(ok ? 200 : 502).json({ ok, apiStatus, apiResponse, entry });
});

/* ------------------------------------------------------------------ 404 */
app.use((req, res) => {
  const content = `<section class="page-hero"><div class="container">
    <h1>Page not found</h1>
    <p class="page-hero-sub">The page you are looking for does not exist. <a href="/" style="color:var(--gold-2)">Return to the homepage</a>.</p>
  </div></section>`;
  res.status(404).type('html').send(layout({
    title: 'Page Not Found', description: 'Page not found.', active: '', content,
  }));
});

/* ------------------------------------------------------------ startup */
// Locally (`npm start`) this file is run directly and starts a listener.
// On Vercel, api/index.js requires this module and uses the exported app
// as the serverless function handler — no listener is started there.
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Shaheen Shah Trading Ltd — http://localhost:${PORT}`);
    console.log(`Admin dashboard: http://localhost:${PORT}/admin`);
    console.log('Note: the Pak Sender API key is configured from the admin dashboard (Pak Sender API Key section).');
  });
}

module.exports = app;
