'use strict';
/* Shaheen Shah Trading Ltd — public site behaviour */

document.getElementById('year').textContent = new Date().getFullYear();

/* Header: solid background after scrolling */
const header = document.getElementById('siteHeader');
const onScroll = () => header.classList.toggle('scrolled', window.scrollY > 24);
window.addEventListener('scroll', onScroll, { passive: true });
onScroll();

/* Mobile navigation */
const navToggle = document.getElementById('navToggle');
const mainNav = document.getElementById('mainNav');
navToggle.addEventListener('click', () => {
  const open = mainNav.classList.toggle('open');
  navToggle.setAttribute('aria-expanded', String(open));
});
mainNav.querySelectorAll('a').forEach((a) =>
  a.addEventListener('click', () => mainNav.classList.remove('open'))
);

/* Scroll-reveal animations (hidden start state only once JS is live) */
const revealEls = document.querySelectorAll('.reveal');
if ('IntersectionObserver' in window && revealEls.length) {
  document.documentElement.classList.add('reveal-ready');
  const io = new IntersectionObserver(
    (entries) => entries.forEach((e) => {
      if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
    }),
    { threshold: 0.12 }
  );
  revealEls.forEach((el) => io.observe(el));
} else {
  revealEls.forEach((el) => el.classList.add('in'));
}

/* Generic AJAX form helper: posts JSON, swaps in a success panel on success */
function wireForm(formId, endpoint, successId) {
  const form = document.getElementById(formId);
  if (!form) return;
  const errorBox = form.querySelector('.form-error');
  const submitBtn = form.querySelector('button[type="submit"]');

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    errorBox.classList.add('hidden');
    const original = submitBtn.textContent;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Please wait…';

    const payload = {};
    new FormData(form).forEach((v, k) => { payload[k] = v; });
    if (form.querySelector('input[type="checkbox"][name="consent"]')) {
      payload.consent = form.querySelector('input[name="consent"]').checked;
    }

    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
      form.classList.add('hidden');
      document.getElementById(successId).classList.remove('hidden');
    } catch (err) {
      errorBox.textContent = err.message;
      errorBox.classList.remove('hidden');
      submitBtn.disabled = false;
      submitBtn.textContent = original;
    }
  });
}

wireForm('consentForm', '/api/consent', 'consentSuccess');
wireForm('contactForm', '/api/contact', 'contactSuccess');
