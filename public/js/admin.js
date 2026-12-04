'use strict';
/* Admin dashboard — Shaheen Shah Trading Ltd */

const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function fmtDate(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? esc(iso) : d.toLocaleString('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

function statusPill(status) {
  if (typeof status === 'number' && status >= 200 && status < 300) {
    return `<span class="pill pill-ok">Sent · ${status}</span>`;
  }
  if (status === 'network_error') return '<span class="pill pill-bad">Network error</span>';
  return `<span class="pill pill-bad">Failed · ${esc(status)}</span>`;
}

function emptyRow(cols, text) {
  return `<tr><td colspan="${cols}"><div class="empty-state">${esc(text)}</div></td></tr>`;
}

async function loadData() {
  const resp = await fetch('/api/admin/data');
  if (resp.status === 401) { window.location.reload(); return; }
  const data = await resp.json();
  if (!data.ok) return;

  $('statConsents').textContent = data.stats.consents;
  $('statSent').textContent = data.stats.sent;
  $('statDelivered').textContent = data.stats.delivered;
  $('statEnquiries').textContent = data.stats.enquiries;
  $('consentCount').textContent = `${data.stats.consents} subscriber${data.stats.consents === 1 ? '' : 's'}`;

  if (!data.smsConfigured) $('smsNotice').classList.remove('hidden');
  else $('smsNotice').classList.add('hidden');
  updatePsKeyUI(data.smsConfigured, data.paksenderKeyMasked);
  updateSenderUI(data.senderId);

  $('consentRows').innerHTML = data.consents.length
    ? data.consents.map((c) => `<tr>
        <td><strong>${esc(c.name)}</strong></td>
        <td class="mono">${esc(c.phone)}</td>
        <td>${fmtDate(c.timestamp)}</td>
        <td><span class="pill pill-ok">Consented · ${esc(c.consentVersion || 'v1')}</span></td>
      </tr>`).join('')
    : emptyRow(4, 'No SMS consent submissions yet. They will appear here as visitors subscribe on the homepage.');

  $('enquiryRows').innerHTML = data.enquiries.length
    ? data.enquiries.map((e) => `<tr>
        <td><strong>${esc(e.name)}</strong><br><span class="mono">${esc(e.email)}</span></td>
        <td class="msg-cell">${esc(e.message)}</td>
        <td>${fmtDate(e.timestamp)}</td>
      </tr>`).join('')
    : emptyRow(3, 'No contact enquiries yet.');

  $('sentRows').innerHTML = data.sent.length
    ? data.sent.map((s) => `<tr>
        <td class="mono">${esc(s.to)}</td>
        <td class="msg-cell">${esc(s.message)}</td>
        <td>${fmtDate(s.at)}</td>
        <td>${statusPill(s.apiStatus)}</td>
      </tr>`).join('')
    : emptyRow(4, 'No messages sent yet.');
}

/* ------------------------------------------------ SMS segment counting */
const GSM7 = "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ\u001bÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM7_EXT = "^{}\\[~]|€";

function smsInfo(text) {
  let units = 0;
  let unicode = false;
  for (const ch of text) {
    if (GSM7.includes(ch)) units += 1;
    else if (GSM7_EXT.includes(ch)) units += 2;
    else { unicode = true; break; }
  }
  if (unicode) {
    const len = [...text].length;
    return { len, segments: len === 0 ? 0 : len <= 70 ? 1 : Math.ceil(len / 67), type: 'Unicode' };
  }
  return { len: units, segments: units === 0 ? 0 : units <= 160 ? 1 : Math.ceil(units / 153), type: 'GSM-7' };
}

const msgBox = $('smsMessage');
const counter = $('charCount');
function updateCounter() {
  const info = smsInfo(msgBox.value);
  counter.innerHTML = `<strong>${info.len}</strong> characters · <strong>${info.segments}</strong> segment${info.segments === 1 ? '' : 's'} · ${info.type}`;
}
msgBox.addEventListener('input', updateCounter);
updateCounter();

/* ------------------------------------------------------------ send SMS */
$('smsForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const btn = $('sendBtn');
  const resultBox = $('sendResult');
  resultBox.classList.add('hidden');
  btn.disabled = true;
  btn.textContent = 'Sending…';
  try {
    const resp = await fetch('/api/admin/send-sms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: $('smsTo').value, message: msgBox.value }),
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.status === 401) { window.location.reload(); return; }

    if (data.configured === false) {
      $('smsNotice').classList.remove('hidden');
      $('smsNoticeText').textContent = data.error;
    } else {
      const ok = Boolean(data.ok);
      resultBox.innerHTML =
        `<div class="api-status ${ok ? 'ok' : 'bad'}">${ok ? '✓ Pak Sender accepted the message' : '✗ Pak Sender returned an error'} — HTTP ${esc(data.apiStatus)}</div>` +
        `<pre>${esc(JSON.stringify(data.apiResponse, null, 2))}</pre>`;
      resultBox.classList.remove('hidden');
      if (ok) { $('smsForm').reset(); updateCounter(); }
    }
    if (data.error && data.configured !== false) {
      resultBox.innerHTML = `<div class="api-status bad">✗ ${esc(data.error)}</div>`;
      resultBox.classList.remove('hidden');
    }
    loadData();
  } catch {
    resultBox.innerHTML = '<div class="api-status bad">✗ Could not reach the server. Please try again.</div>';
    resultBox.classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Send SMS';
  }
});

/* ------------------------------------------------- Pak Sender API key */
function updatePsKeyUI(configured, masked) {
  $('psKeyStatus').textContent = configured ? `Configured \u00b7 ${masked || ''}` : 'Not configured';
  $('psKeyRemoveBtn').classList.toggle('hidden', !configured);
}

function psKeyMsg(html, ok) {
  const box = $('psKeyResult');
  box.innerHTML = `<div class="api-status ${ok ? 'ok' : 'bad'}">${html}</div>`;
  box.classList.remove('hidden');
}

$('psKeyForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const btn = $('psKeySaveBtn');
  btn.disabled = true;
  btn.textContent = 'Saving\u2026';
  try {
    const resp = await fetch('/api/admin/paksender', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: $('psKeyInput').value }),
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.status === 401) { window.location.reload(); return; }
    if (!data.ok) { psKeyMsg(`\u2717 ${esc(data.error || 'Could not save the API key.')}`, false); return; }
    $('psKeyInput').value = '';
    psKeyMsg('\u2713 API key saved. SMS sending is now enabled.', true);
    loadData();
  } catch {
    psKeyMsg('\u2717 Could not reach the server. Please try again.', false);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save API Key';
  }
});

/* --------------------------------------------------- Brand Sender ID */
function updateSenderUI(senderId) {
  if (!senderId) return;
  $('senderStatus').textContent = senderId;
  if (!$('senderInput').value) $('senderInput').value = senderId;
}

function senderMsg(html, ok) {
  const box = $('senderResult');
  box.innerHTML = `<div class="api-status ${ok ? 'ok' : 'bad'}">${html}</div>`;
  box.classList.remove('hidden');
}

$('senderForm').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const btn = $('senderSaveBtn');
  btn.disabled = true;
  btn.textContent = 'Saving...';
  try {
    const resp = await fetch('/api/admin/sender', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ senderId: $('senderInput').value }),
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.status === 401) { window.location.reload(); return; }
    if (!data.ok) { senderMsg(`✗ ${esc(data.error || 'Could not save the Sender ID.')}`, false); return; }
    senderMsg(`✓ Sender ID saved. Messages will now be sent from ${esc(data.senderId)}.`, true);
    loadData();
  } catch {
    senderMsg('✗ Could not reach the server. Please try again.', false);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save Sender ID';
  }
});

$('psKeyRemoveBtn').addEventListener('click', async () => {
  try {
    const resp = await fetch('/api/admin/paksender/remove', { method: 'POST' });
    if (resp.status === 401) { window.location.reload(); return; }
    psKeyMsg('API key removed. SMS sending is disabled until a new key is saved.', true);
    loadData();
  } catch {
    psKeyMsg('\u2717 Could not reach the server. Please try again.', false);
  }
});

loadData();
