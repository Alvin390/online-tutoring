/**
 * The owner console's one page — 013Fixes / 38. No build step: plain HTML and
 * a small script. School data is only ever put on the page as text
 * (textContent), never as HTML. The script runs under a per-response nonce
 * (Content-Security-Policy, console/worker.js).
 */

import { schoolsStyle, newSchoolMarkup, jobsMarkup, schoolsScript } from './pageSchools.js';

export function pageHtml(nonce) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Owner console</title>
<style nonce="${nonce}">
  :root { color-scheme: light; --line: #d9dde3; --muted: #5c6670; --bad: #b42318; --warn: #b54708; --ok: #067647; }
  body { font: 15px/1.45 system-ui, -apple-system, Segoe UI, Roboto, sans-serif; margin: 0; background: #f6f7f9; color: #1d2329; }
  main { max-width: 1200px; margin: 0 auto; padding: 16px; }
  h1 { font-size: 20px; margin: 8px 0 16px; }
  .card { background: #fff; border: 1px solid var(--line); border-radius: 8px; padding: 16px; margin-bottom: 16px; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  input { font: inherit; padding: 6px 8px; border: 1px solid var(--line); border-radius: 6px; }
  button { font: inherit; padding: 6px 12px; border: 1px solid #3056d3; background: #3056d3; color: #fff; border-radius: 6px; cursor: pointer; }
  button.link { background: none; color: #3056d3; border: none; padding: 0; }
  button:disabled { opacity: .5; cursor: default; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; }
  th, td { text-align: left; padding: 8px; border-bottom: 1px solid var(--line); vertical-align: top; }
  th { font-size: 12px; text-transform: uppercase; color: var(--muted); }
  .muted { color: var(--muted); font-size: 13px; }
  .bad { color: var(--bad); font-weight: 600; } .warn { color: var(--warn); font-weight: 600; } .ok { color: var(--ok); }
  .scroll { overflow-x: auto; }
  .gap { margin-top: 8px; } .wide { width: 100%; box-sizing: border-box; }
  [hidden] { display: none !important; }
  .card h2 { font-size: 16px; margin-top: 0; }
  .between { justify-content: space-between; }
  .badge { display: inline-block; font-size: 12px; padding: 1px 8px; border-radius: 10px; border: 1px solid var(--line); }
  .badge.ready { color: var(--ok); border-color: var(--ok); } .badge.suspended, .badge.failed { color: var(--bad); border-color: var(--bad); }
  .badge.provisioning, .badge.deleting { color: var(--warn); border-color: var(--warn); }
  .edit { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 8px; margin: 8px 0 12px; }
  .edit label { display: flex; flex-direction: column; font-size: 13px; color: var(--muted); gap: 2px; }
  .edit textarea { font: inherit; padding: 6px 8px; border: 1px solid var(--line); border-radius: 6px; min-height: 60px; }
  .sub { display: block; font-size: 12px; color: var(--muted); }
  button.danger { background: var(--bad); border-color: var(--bad); }
  .card.warnbox { border-color: var(--bad); }${schoolsStyle}</style>
</head>
<body>
<main>
  <h1>Owner console</h1>

  <section id="signin" class="card" hidden>
    <form id="signin-form" class="row" autocomplete="off">
      <label for="password">Password</label>
      <input id="password" name="password" type="password" required autocomplete="current-password">
      <button type="submit">Sign in</button>
    </form>
    <p id="signin-error" class="bad" role="alert"></p>
  </section>

  <section id="app" hidden>
    <div class="card">
      <div class="row between">
        <span class="muted" id="checked">Not loaded yet.</span>
        <span class="row">
          <input id="search" type="search" placeholder="Search name, contact, location" aria-label="Search schools" maxlength="80">
          <button type="button" id="refresh">Refresh</button>
          <button type="button" id="signout" class="link">Sign out</button>
        </span>
      </div>
      <div class="scroll">
        <table aria-label="Schools">
          <thead><tr>
            <th>School</th><th>State</th><th>Plan</th><th>Status</th><th>Days left</th><th>Last payment</th>
            <th>Usage</th><th>SMS units</th><th>Modes</th><th>Version</th><th></th>
          </tr></thead>
          <tbody id="rows"></tbody>
        </table>
      </div>
      <p class="muted">Plans and payments are changed in each school's own superadmin (the link on each row).</p>
    </div>

${newSchoolMarkup}

    <div class="card">
      <h2>Schools</h2>
      <ul id="registry" class="schools"></ul>
      <form id="suspend-form" class="card warnbox" hidden>
        <h2 id="suspend-title">Suspend</h2>
        <p id="suspend-what"></p>
        <label class="muted" for="s-message">Message for the school's users (optional)</label>
        <input id="s-message" maxlength="300" class="wide">
        <div class="row gap"><button type="submit" id="s-go" class="danger">Suspend</button><button type="button" id="suspend-cancel" class="link">Cancel</button></div>
        <p id="suspend-note" role="status"></p>
      </form>
      <form id="delete-form" class="card warnbox" hidden autocomplete="off">
        <h2 id="delete-title">Delete</h2>
        <p><strong>This removes, for good:</strong></p>
        <ul>
          <li>the school's Worker (its web address stops at once);</li>
          <li>its Firebase project with all its data and logins (Google keeps it 30 days, then deletes it for good);</li>
          <li>its entry here and its secrets.</li>
        </ul>
        <div class="edit">
          <label>Type the slug <span id="d-slug-hint"></span><input id="d-slug" autocomplete="off"></label>
          <label>Your console password<input id="d-pass" type="password" autocomplete="current-password"></label>
        </div>
        <label id="d-pilot-row" hidden><input type="checkbox" id="d-pilot"> This is the pilot school</label>
        <div class="row gap"><button type="submit" id="d-go" class="danger" disabled>Delete permanently</button><button type="button" id="delete-cancel" class="link">Cancel</button></div>
        <p id="delete-note" role="status"></p>
      </form>
      <form id="logins-form" class="card" hidden autocomplete="off">
        <h2 id="logins-title">Logins</h2>
        <p class="muted" id="logins-current"></p>
        <div class="edit">
          <label>Which login<select id="l-kind"><option value="superadmin">Superadmin</option><option value="developer">Developer</option></select></label>
          <label>New email (optional)<input id="l-email" type="email" maxlength="320" autocomplete="off"></label>
          <label>New password (optional, 12+ characters)<input id="l-pass" type="password" maxlength="256" autocomplete="new-password"></label>
          <label>New password again<input id="l-pass2" type="password" maxlength="256" autocomplete="new-password"></label>
        </div>
        <p class="muted">The school owner manages their own login and staff in the school's dashboard. Passwords are sent once to the school and never kept here.</p>
        <div class="row"><button type="submit">Save login</button><button type="button" id="logins-cancel" class="link">Close</button></div>
        <p id="logins-note" role="status"></p>
      </form>
      <form id="edit-form" class="card" hidden>
        <h2 id="edit-title">Edit</h2>
        <div class="edit">
          <label>Name (console only)<input id="e-name" required maxlength="60"></label>
          <label>Contact person<input id="e-person" maxlength="80"></label>
          <label>Phone<input id="e-phone" maxlength="20" inputmode="tel"></label>
          <label>Email<input id="e-email" type="email" maxlength="200"></label>
          <label>Location<input id="e-location" maxlength="120"></label>
          <label>Notes<textarea id="e-notes" maxlength="1000"></textarea></label>
          <label>Slug<input id="e-slug" maxlength="40"></label>
          <label>Worker name<input id="e-worker" maxlength="63"></label>
          <label>Google project id<input id="e-project" maxlength="30"></label>
        </div>
        <p class="muted">The address is fixed. Slug, Worker and project id are entered once, then read-only.</p>
        <div class="row"><button type="submit">Save</button><button type="button" id="edit-cancel" class="link">Cancel</button></div>
        <p id="edit-error" class="bad" role="alert"></p>
      </form>
      <details class="byhand"><summary>List a school that was made by hand</summary>
      <form id="add-form" class="row">
        <input id="add-name" placeholder="School name" required maxlength="60">
        <input id="add-url" placeholder="https://school.example" required>
        <input id="add-secret" placeholder="Secret name (optional)" maxlength="45">
        <button type="submit">Add school</button>
      </form>
      <p id="registry-error" class="bad" role="alert"></p>
      </details>
    </div>

${jobsMarkup}

    <div class="card" id="nova-card">
      <h2>Nova</h2>
      <p class="muted" id="nova-note">No figures yet: the first come in at 03:00 Nairobi.</p>
      <div class="scroll"><table aria-label="Nova by school"><thead><tr><th>School</th><th>Questions (yesterday / 7 days)</th><th>AI / written (7 days)</th><th>Neurons yesterday (% of share)</th><th>👍 / 👎 (7 days, 👎 per answer)</th><th>Didn't match</th><th>Unanswered</th></tr></thead><tbody id="nova-rows"></tbody></table></div>
      <p class="muted">A red row: 👎 on more than 1 answer in 10, over 30 or more answers. Time to look at a better model.</p>
      <p><button type="button" id="nova-copy" hidden>Copy for Claude</button> <span class="muted" id="nova-copied" role="status"></span></p>
      <h3>Learned wordings</h3>
      <p class="muted">Wordings 3 different teachers matched to the same answer by picking a "Did you mean…" choice. Every school uses them. Remove one that points to the wrong answer: the schools drop it at 03:00 Nairobi.</p>
      <ul id="nova-learned"></ul>
      <p class="muted" id="nova-conflicts"></p>
    </div>

    <div class="card" id="relay-card">
      <h2>Payments relay</h2>
      <p class="muted">Paystack's events, passed on to every school (the last 200). Each school keeps only its own.</p>
      <div class="scroll"><table aria-label="Relay log"><thead><tr><th>When</th><th>Mode</th><th>Event</th><th>Reference</th><th>Schools</th><th>Paystack told</th></tr></thead><tbody id="relay-rows"></tbody></table></div>
    </div>

    <div class="card" id="digest-card">
      <h2>Daily digest</h2>
      <form id="digest-form" class="row">
        <label for="digest-to">Email to</label>
        <input id="digest-to" type="email" maxlength="200">
        <button type="submit">Save</button>
      </form>
      <p id="digest-note" class="muted"></p>
    </div>
  </section>
</main>
<script nonce="${nonce}">
(() => {
  const $ = (id) => document.getElementById(id);
  const post = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' });
  const cell = (tr, text, cls) => { const td = document.createElement('td'); td.textContent = text ?? ''; if (cls) td.className = cls; tr.appendChild(td); return td; };

  function show(signedIn) { $('signin').hidden = signedIn; $('app').hidden = !signedIn; }

  async function loadRegistry() {
    const res = await fetch('/api/registry', { credentials: 'same-origin' });
    if (res.status === 401) { show(false); return false; }
    const { schools } = await res.json();
    known = schools;
    const ul = $('registry'); ul.textContent = '';
    for (const s of schools) ul.appendChild(schoolRow(s));
    return true;
  }

  // One panel (edit, logins, suspend, delete) at a time, brought into view.
  function openPanel(id) {
    for (const f of ['edit-form', 'logins-form', 'suspend-form', 'delete-form']) $(f).hidden = f !== id;
    $('d-pass').value = '';
    if ($(id).scrollIntoView) $(id).scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  let known = [];
  let editing = null;
  const FIELDS = { 'e-person': 'person', 'e-phone': 'phone', 'e-email': 'email', 'e-location': 'location', 'e-notes': 'notes' };
  const ONCE = { 'e-slug': 'slug', 'e-worker': 'workerName', 'e-project': 'firebaseProjectId' };
  function openEdit(s) {
    editing = s.id; $('edit-error').textContent = '';
    $('edit-title').textContent = 'Edit ' + s.name;
    $('e-name').value = s.name;
    for (const [id, key] of Object.entries(FIELDS)) $(id).value = (s.contact || {})[key] || '';
    for (const [id, key] of Object.entries(ONCE)) { $(id).value = s[key] || ''; $(id).readOnly = Boolean(s[key]); }
    openPanel('edit-form'); $('e-name').focus();
  }
  $('edit-cancel').onclick = () => { $('edit-form').hidden = true; editing = null; };
  $('edit-form').onsubmit = async (e) => {
    e.preventDefault(); $('edit-error').textContent = '';
    const contact = {}; for (const [id, key] of Object.entries(FIELDS)) contact[key] = $(id).value;
    const body = { action: 'edit', id: editing, name: $('e-name').value, contact };
    for (const [id, key] of Object.entries(ONCE)) if (!$(id).readOnly && $(id).value.trim()) body[key] = $(id).value.trim();
    const res = await post('/api/registry', body);
    if (!res.ok) { $('edit-error').textContent = (await res.json().catch(() => ({}))).error?.message || 'That did not work.'; return; }
    $('edit-form').hidden = true; editing = null; await refreshAll();
  };

  let target = null;
  function openSuspend(s) {
    target = s; const on = s.status !== 'suspended';
    $('suspend-title').textContent = (on ? 'Suspend ' : 'Reactivate ') + s.name;
    $('suspend-what').textContent = on ? 'Students and teachers of ' + s.name + ' will be locked out until you reactivate it. Its superadmin still signs in; nothing is deleted.' : 'Everyone at ' + s.name + ' gets back in, as before.';
    $('s-message').value = ''; $('s-message').hidden = !on; $('s-message').previousElementSibling.hidden = !on;
    $('s-go').textContent = on ? 'Suspend' : 'Reactivate'; $('s-go').className = on ? 'danger' : '';
    $('suspend-note').textContent = ''; openPanel('suspend-form');
  }
  $('suspend-cancel').onclick = () => { $('suspend-form').hidden = true; };
  $('suspend-form').onsubmit = async (e) => {
    e.preventDefault(); const on = target.status !== 'suspended'; const note = $('suspend-note');
    const res = await post('/api/suspension', { id: target.id, action: on ? 'suspend' : 'reactivate', ...(on && $('s-message').value.trim() ? { message: $('s-message').value.trim() } : {}) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { note.className = 'bad'; note.textContent = (j.error && j.error.message) || 'That did not work.'; return; }
    $('suspend-form').hidden = true; await refreshAll();
  };
  function deleteReady() {
    const slugOk = Boolean(target && target.slug) && $('d-slug').value === target.slug;
    const pilotOk = !target || !target.pilot || $('d-pilot').checked;
    $('d-go').disabled = !(slugOk && $('d-pass').value.length > 0 && pilotOk);
  }
  function openDelete(s) {
    target = s; $('delete-title').textContent = 'Delete ' + s.name;
    $('d-slug-hint').textContent = s.slug ? '(' + s.slug + ')' : '(none yet: enter it in Edit first)';
    $('d-slug').value = ''; $('d-pass').value = ''; $('d-pilot').checked = false; $('d-pilot-row').hidden = !s.pilot;
    $('delete-note').textContent = ''; deleteReady(); openPanel('delete-form');
  }
  for (const id of ['d-slug', 'd-pass', 'd-pilot']) $(id).addEventListener('input', deleteReady);
  $('d-pilot').addEventListener('change', deleteReady);
  $('delete-cancel').onclick = () => { $('delete-form').hidden = true; $('d-pass').value = ''; };
  $('delete-form').onsubmit = async (e) => {
    e.preventDefault(); if ($('d-go').disabled) return;
    $('d-go').disabled = true; // a double click sends one request
    const res = await post('/api/delete', { id: target.id, slug: $('d-slug').value, password: $('d-pass').value, pilotConfirmed: $('d-pilot').checked });
    $('d-pass').value = ''; deleteReady();
    const j = await res.json().catch(() => ({}));
    $('delete-note').className = res.ok ? 'ok' : 'bad';
    $('delete-note').textContent = (j.error && j.error.message) || (res.ok ? 'Deleting. ' + (j.message || '') : 'That did not work.');
    if (res.ok && j.job) { $('delete-form').hidden = true; watch(j.job, target.name); await refreshAll(); }
  };

  let loginsFor = null;
  function showCurrentLogins() {
    const row = lastRows.find((r) => r.id === loginsFor) || {};
    const l = row.logins || {};
    $('logins-current').textContent = 'Superadmin: ' + (l.superadmin || 'unknown') + ' \u00b7 Developer: ' + (l.developer || 'none') + ' \u00b7 School owner: ' + (l.owner || 'unknown') + (row.logins ? '' : ' (refresh the table to read them)');
  }
  function openLogins(s) {
    loginsFor = s.id; $('logins-title').textContent = 'Logins \u2014 ' + s.name; $('logins-note').textContent = '';
    $('l-email').value = ''; $('l-pass').value = ''; $('l-pass2').value = '';
    showCurrentLogins(); openPanel('logins-form');
  }
  $('logins-cancel').onclick = () => { $('logins-form').hidden = true; loginsFor = null; };
  $('logins-form').onsubmit = async (e) => {
    e.preventDefault(); const note = $('logins-note'); note.className = ''; note.textContent = '';
    const email = $('l-email').value.trim(); const p1 = $('l-pass').value; const p2 = $('l-pass2').value;
    if (!email && !p1) { note.className = 'bad'; note.textContent = 'Give a new email, a new password, or both.'; return; }
    if (p1 && p1 !== p2) { note.className = 'bad'; note.textContent = 'The two passwords are not the same.'; return; }
    if (p1 && p1.length < 12) { note.className = 'bad'; note.textContent = 'Use at least 12 characters.'; return; }
    const body = { id: loginsFor, kind: $('l-kind').value, ...(email ? { email } : {}), ...(p1 ? { password: p1, passwordAgain: p2 } : {}) };
    $('l-pass').value = ''; $('l-pass2').value = '';
    const res = await post('/api/logins', body);
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { note.className = 'bad'; note.textContent = (j.error && j.error.message) || 'That did not work.'; return; }
    note.className = 'ok'; note.textContent = 'Saved' + (j.email ? ' (' + j.email + ')' : '') + '.';
    $('l-email').value = ''; await loadTable(); showCurrentLogins();
  };

  let lastRows = [];
  function matches(r, q) {
    if (!q) return true;
    const s = known.find((k) => k.id === r.id) || {};
    const c = s.contact || {};
    return [r.name, c.person, c.location, c.phone, c.email].some((v) => String(v || '').toLowerCase().includes(q));
  }
  const STATE = { ready: 'Ready', suspended: 'Suspended', provisioning: 'Provisioning\\u2026', failed: 'Failed', deleting: 'Deleting\\u2026' };
  function drawRows() {
    const q = $('search').value.trim().toLowerCase();
    const body = $('rows'); body.textContent = '';
    for (const r of lastRows.filter((x) => matches(x, q))) {
      const tr = document.createElement('tr');
      const name = cell(tr, r.name);
      if (r.contactPerson || r.location) { const sub = document.createElement('span'); sub.className = 'sub'; sub.textContent = [r.contactPerson, r.location].filter(Boolean).join(' \\u00b7 '); name.appendChild(sub); }
      const st = document.createElement('td'); const b = document.createElement('span'); b.className = 'badge ' + (r.state || 'ready'); b.textContent = STATE[r.state] || 'Ready'; st.appendChild(b); tr.appendChild(st);
      if (!r.reachable) {
        const td = cell(tr, "Can't reach this school (" + (r.error || 'no answer') + ')', 'bad'); td.colSpan = 8;
      } else {
        cell(tr, r.plan); cell(tr, r.status, r.statusClass); cell(tr, r.daysLeft, r.daysClass); cell(tr, r.lastPayment);
        cell(tr, r.usage, r.usageClass); cell(tr, r.sms, r.smsClass); cell(tr, r.modes, r.modesClass); cell(tr, r.version + (r.behind ? ' (not the pilot’s)' : ''), r.behind ? 'warn' : '');
      }
      const td = document.createElement('td'); const a = document.createElement('a');
      a.href = r.superadminUrl; a.textContent = 'Superadmin'; a.target = '_blank'; a.rel = 'noopener noreferrer';
      td.appendChild(a); tr.appendChild(td); body.appendChild(tr);
    }
  }
  $('search').oninput = drawRows;

  async function loadTable() {
    $('refresh').disabled = true; $('checked').textContent = 'Checking every school\\u2026';
    try {
      const res = await fetch('/api/schools', { credentials: 'same-origin' });
      if (res.status === 401) { show(false); return; }
      const { rows, checkedAt } = await res.json();
      lastRows = rows; drawRows();
      $('checked').textContent = rows.length ? 'Checked ' + new Date(checkedAt).toLocaleString() : 'No schools yet: add one below.';
    } catch { $('checked').textContent = 'Could not load. Try Refresh.'; }
    finally { $('refresh').disabled = false; }
  }

  async function loadDigest() {
    const res = await fetch('/api/settings', { credentials: 'same-origin' });
    if (!res.ok) return;
    const s = await res.json();
    $('digest-to').value = s.digestTo || '';
    $('digest-note').textContent = s.digestTo ? 'Sent every morning (Nairobi) to ' + s.digestTo + '.' : 'No address yet: the daily digest is not sent.';
  }

  async function loadRelay() {
    const res = await fetch('/api/relay', { credentials: 'same-origin' });
    if (!res.ok) return;
    const entries = (await res.json()).entries || [];
    const body = $('relay-rows'); body.textContent = '';
    for (const e of entries.slice(0, 50)) {
      const tr = document.createElement('tr');
      cell(tr, new Date(e.at).toLocaleString()); cell(tr, e.mode); cell(tr, e.event || '?'); cell(tr, e.reference || '');
      cell(tr, (e.results || []).map((r) => r.name + ': ' + (r.status || r.error)).join(', ') || 'no school');
      cell(tr, String(e.answered), e.answered === 200 ? 'ok' : 'bad');
      body.appendChild(tr);
    }
    if (!entries.length) { const tr = document.createElement('tr'); cell(tr, 'Nothing relayed yet.').colSpan = 6; body.appendChild(tr); }
  }

  async function loadNova() {
    const res = await fetch('/api/nova', { credentials: 'same-origin' });
    if (!res.ok) return;
    const s = await res.json();
    const body = $('nova-rows'); body.textContent = '';
    const fmt = (v) => Number(v || 0).toLocaleString('en-US');
    for (const r of s.rows || []) {
      const tr = document.createElement('tr');
      if (r.flag) tr.className = 'bad';
      cell(tr, r.name); cell(tr, fmt(r.yesterday.questions) + ' / ' + fmt(r.week.questions));
      cell(tr, fmt(r.week.aiAnswers) + ' / ' + fmt(r.week.writtenAnswers));
      cell(tr, fmt(r.yesterday.neurons) + (r.yesterday.sharePct == null ? '' : ' (' + r.yesterday.sharePct + '%)'));
      cell(tr, fmt(r.week.up) + ' / ' + fmt(r.week.down) + ' (' + r.week.downRate + '% 👎)');
      cell(tr, fmt(r.week.mismatch)); cell(tr, fmt(r.week.unanswered));
      body.appendChild(tr);
    }
    const copy = $('nova-copy');
    copy.hidden = !s.forClaude;
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(s.forClaude); $('nova-copied').textContent = 'Copied: paste it to Claude.'; }
      catch { $('nova-copied').textContent = 'Could not copy here.'; }
    };
    const learnedList = $('nova-learned'); learnedList.textContent = '';
    const learned = s.learned || { learnedWords: [], conflicts: [] };
    for (const w of learned.learnedWords) {
      const li = document.createElement('li');
      li.appendChild(document.createTextNode('“' + w.phrase + '” → ' + w.noteId));
      const b = document.createElement('button'); b.type = 'button'; b.className = 'link'; b.textContent = 'Remove';
      b.addEventListener('click', async () => {
        b.disabled = true;
        const r = await fetch('/api/nova', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'remove', phrase: w.phrase, noteId: w.noteId }) });
        if (r.ok) li.remove(); else b.disabled = false;
      });
      li.appendChild(document.createTextNode(' ')); li.appendChild(b);
      learnedList.appendChild(li);
    }
    if (!learned.learnedWords.length) { const li = document.createElement('li'); li.className = 'muted'; li.textContent = 'None yet.'; learnedList.appendChild(li); }
    $('nova-conflicts').textContent = learned.conflicts.length ? 'Not adopted (two answers claimed them): ' + learned.conflicts.map((c) => '“' + c.phrase + '” (' + c.noteIds.join(', ') + ')').join('; ') + '.' : '';
    if (s.daysWithFigures) $('nova-note').textContent = 'The pool: ' + fmt(s.pool) + ' neurons a day, shared by package. Yesterday ' + fmt(s.yesterdayNeurons) + ' of them were used. It ran out before 6 pm on ' + s.earlyDays + ' of the last ' + s.daysWithFigures + ' days.';
  }

${schoolsScript}
  async function refreshAll() { if (await loadRegistry()) { show(true); await Promise.all([loadTable(), loadDigest(), loadRelay(), loadJobs(), loadNova()]); } }

  $('signin-form').onsubmit = async (e) => {
    e.preventDefault(); $('signin-error').textContent = '';
    const res = await post('/login', { password: $('password').value });
    $('password').value = '';
    if (res.ok) { await refreshAll(); return; }
    $('signin-error').textContent = res.status === 429 ? 'Too many tries. Wait a minute.' : res.status === 503 ? 'The console is not set up yet.' : 'Wrong password.';
  };
  $('signout').onclick = async () => { await post('/logout', {}); show(false); };
  $('refresh').onclick = loadTable;
  $('add-form').onsubmit = async (e) => {
    e.preventDefault(); $('registry-error').textContent = '';
    const res = await post('/api/registry', { action: 'add', name: $('add-name').value, url: $('add-url').value, secretRef: $('add-secret').value || undefined });
    if (!res.ok) { $('registry-error').textContent = (await res.json().catch(() => ({}))).error?.message || 'That did not work.'; return; }
    $('add-form').reset(); await refreshAll();
  };
  $('digest-form').onsubmit = async (e) => {
    e.preventDefault();
    const res = await post('/api/settings', { digestTo: $('digest-to').value.trim() });
    $('digest-note').textContent = res.ok ? 'Saved.' : ((await res.json().catch(() => ({}))).error?.message || 'That did not work.');
    if (res.ok) await loadDigest();
  };

  refreshAll();
})();
</script>
</body>
</html>`;
}
