// Organiser tools: download the raw votes, or wipe them before the event.

import { apiUrl, requestJson } from './common.js';

const $ = (id) => document.getElementById(id);
const tokenInput = $('token');
const message = $('message');
const summary = $('summary');

function say(text, isError = false) {
  message.textContent = text;
  message.classList.toggle('is-error', isError);
}

function authHeaders() {
  return { Authorization: `Bearer ${tokenInput.value.trim()}` };
}

function needToken() {
  const token = tokenInput.value.trim();
  if (!token) {
    say('Najprv zadaj heslo správcu.', true);
    tokenInput.focus();
    return true;
  }
  // Letters with diacritics cannot travel in a request header, and no
  // generated password contains them.
  if (/[^\x21-\x7e]/.test(token)) {
    say('Heslo správcu nesedí.', true);
    tokenInput.focus();
    return true;
  }
  return false;
}

function explain(status) {
  if (status === 401) return 'Heslo správcu nesedí.';
  if (status === 429) return 'Príliš veľa pokusov. Počkaj minútu a skús to znova.';
  return 'Server odpovedal chybou. Skús to znova.';
}

async function refreshSummary() {
  try {
    const response = await requestJson('/api/results');
    if (!response.ok) throw new Error('bad answer');
    summary.textContent = `${response.data.title}. Odoslaných rebríčkov: ${response.data.total}`;
  } catch {
    summary.textContent = 'Server je nedostupný.';
  }
}

$('export').addEventListener('click', async () => {
  if (needToken()) return;
  say('Pripravujem súbor…');
  try {
    const response = await fetch(apiUrl('/api/admin/export.csv'), { headers: authHeaders() });
    if (!response.ok) {
      say(explain(response.status), true);
      return;
    }
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = 'tierlist-hlasy.csv';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    say('Súbor je stiahnutý.');
  } catch {
    say('Server je nedostupný. Skontroluj pripojenie.', true);
  }
});

$('reset').addEventListener('click', async () => {
  if (needToken()) return;
  const sure = window.confirm(
    'Naozaj vymazať všetky hlasy? Spoločný rebríček sa vyprázdni všetkým. Záloha zostane na serveri v priečinku data.'
  );
  if (!sure) return;
  say('Mažem hlasy…');
  try {
    const response = await requestJson('/api/admin/reset', { method: 'POST', headers: authHeaders() });
    if (!response.ok) {
      say(explain(response.status), true);
      return;
    }
    say('Hlasy sú vymazané. Rebríček začína od nuly.');
    refreshSummary();
  } catch {
    say('Server je nedostupný. Skontroluj pripojenie.', true);
  }
});

$('admin-form').addEventListener('submit', (event) => event.preventDefault());

refreshSummary();
