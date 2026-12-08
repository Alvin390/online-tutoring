/**
 * The page's Release C parts — 016Fixes / 12, 13: "New school", its progress
 * and welcome pack, and the jobs (releases, rollbacks, deletes). Markup and
 * script text placed into console/page.js. Like the rest of the page: no
 * build, no HTML from data (textContent only).
 *
 * The typed passwords stay in this page's memory until the school is up, go
 * once to POST /api/schools/setup, and are then dropped. Leaving the page is
 * safe: "Finish setup" on the school asks for them again.
 *
 * Plain strings: no backslashes, backticks or dollar-braces in here.
 */

const loginFields = (key, label) => `
          <fieldset><legend>${label}</legend>
            <label>Email<input id="n-${key}-email" type="email" maxlength="320" autocomplete="off"></label>
            <label>Password (12+ characters)<input id="n-${key}-pass" type="password" maxlength="256" autocomplete="new-password"></label>
            <label>Password again<input id="n-${key}-pass2" type="password" maxlength="256" autocomplete="new-password"></label>
          </fieldset>`;

export const schoolsStyle = `
  .edit fieldset { border: 1px solid var(--line); border-radius: 6px; display: flex; flex-direction: column; gap: 6px; padding: 8px; min-width: 0; }
  .edit legend { font-size: 13px; font-weight: 600; padding: 0 4px; }
  select { font: inherit; padding: 6px 8px; border: 1px solid var(--line); border-radius: 6px; background: #fff; }
  input, select, textarea { max-width: 100%; box-sizing: border-box; }
  button.plain { background: #fff; color: #1d2329; border-color: var(--line); }
  button.plain:hover { background: #f0f2f5; border-color: #b8bfc8; }
  button.plain.risky { color: var(--bad); border-color: var(--bad); }
  button.plain.risky:hover { background: #fef3f2; }
  button:focus-visible { outline: 2px solid #3056d3; outline-offset: 2px; }
  .schools { list-style: none; margin: 0 0 12px; padding: 0; }
  .schools li { display: flex; flex-wrap: wrap; gap: 10px 16px; align-items: center; justify-content: space-between; padding: 14px 0; border-bottom: 1px solid var(--line); }
  .schools .who { flex: 1 1 260px; min-width: 0; overflow-wrap: anywhere; }
  .schools .who strong { font-size: 15px; margin-right: 8px; }
  .schools .who a { display: block; font-size: 13px; color: var(--muted); }
  .schools .acts { display: flex; flex-wrap: wrap; gap: 8px; }
  .schools .acts button { font-size: 14px; min-height: 36px; }
  .byhand summary { cursor: pointer; color: var(--muted); font-size: 13px; } .byhand form { margin-top: 10px; }
  @media (max-width: 600px) { .schools .acts { width: 100%; display: grid; grid-template-columns: 1fr 1fr; } .schools .acts button { min-height: 44px; } }
  #progress-steps { padding-left: 20px; } .pack { border-color: var(--ok); overflow-wrap: anywhere; }
`;

export const newSchoolMarkup = `
    <div class="card" id="new-card">
      <div class="row between"><h2>New school</h2><button type="button" id="new-open">New school</button></div>
      <form id="new-form" hidden autocomplete="off">
        <div class="edit" id="new-details">
          <label>School name (console only)<input id="n-name" maxlength="60"></label>
          <label>Address<input id="n-slug" maxlength="22" autocapitalize="none" spellcheck="false"><span class="sub" id="n-address"></span></label>
          <label>Contact person (optional)<input id="n-person" maxlength="80"></label>
          <label>Phone (optional)<input id="n-phone" maxlength="20" inputmode="tel"></label>
          <label>Email (optional)<input id="n-email" type="email" maxlength="200"></label>
          <label>Location (optional)<input id="n-location" maxlength="120"></label>
        </div>
        <div class="edit">
          <label>How it starts<select id="n-kind"><option value="gift">Gift</option><option value="trial">Trial</option><option value="paid">Paid</option><option value="not_started">Not started (locked)</option></select></label>
          <label>Plan<select id="n-tier"><option value="bronze">Bronze</option><option value="silver">Silver</option><option value="gold">Gold</option></select></label>
          <label data-kind="gift">Until (empty: for ever)<input id="n-until" type="date"></label>
          <label data-kind="trial">Days (1 to 90)<input id="n-days" type="number" min="1" max="90" value="14"></label>
          <label data-kind="paid">Months (1 to 12)<input id="n-months" type="number" min="1" max="12" value="1"></label>
          <label data-kind="paid">Amount paid (KES)<input id="n-amount" type="number" min="1"></label>
          <label data-kind="paid">Paid by<select id="n-method"><option value="mpesa">M-Pesa</option><option value="cash">Cash</option><option value="bank">Bank</option></select></label>
          <label data-kind="paid">Payment code (optional)<input id="n-code" maxlength="20"></label>
          <label data-kind="paid">Paid on (empty: today)<input id="n-paidat" type="date"></label>
          <label data-kind="paid">Note (optional)<input id="n-note" maxlength="300"></label>
        </div>
        <div class="edit">${loginFields('owner', 'School owner')}${loginFields('superadmin', 'Superadmin')}${loginFields('developer', 'Developer')}
        </div>
        <p class="muted">Three different emails. The passwords go straight to the new school and are never kept here.</p>
        <div class="row"><button type="submit" id="new-go">Create school</button><button type="button" id="new-cancel" class="link">Cancel</button></div>
        <p id="new-error" class="bad" role="alert"></p>
      </form>
      <div id="progress" hidden>
        <h2 id="progress-title">Creating</h2>
        <p id="progress-state" role="status"></p>
        <ol id="progress-steps" class="muted"></ol>
        <div class="row"><button type="button" id="progress-retry" hidden>Retry</button><button type="button" id="progress-close" class="link">Hide</button></div>
      </div>
      <div id="welcome" class="card pack" hidden></div>
    </div>`;

export const jobsMarkup = `
    <div class="card" id="jobs-card">
      <div class="row between"><h2>Releases and jobs</h2><button type="button" id="fleet-go">Release to all schools</button></div>
      <p class="muted">Sends the version the pilot runs to every other school, one at a time. It stops at the first failure.</p>
      <p id="jobs-note" role="status"></p>
      <div class="scroll"><table aria-label="Jobs"><thead><tr><th>When</th><th>Job</th><th>School</th><th>State</th><th>Last step</th><th></th></tr></thead><tbody id="jobs-rows"></tbody></table></div>
    </div>`;

export const schoolsScript = `
  // ── 016Fixes / 12, 13: new school, progress, jobs ──
  const val = (id) => $(id).value.trim();
  const reply = async (res) => ({ ok: res.ok, status: res.status, j: await res.json().catch(() => ({})) });
  const why = (r) => (r.j.error && r.j.error.message) || 'That did not work.';
  const JOB = { provision: 'New school', fleet: 'Release', delete: 'Delete' };
  const JOB_STATE = { queued: 'Queued', waiting: 'Waiting', running: 'Running', failed: 'Failed', done: 'Done' };
  let setupFor = null;      // a school id: the form finishes that school's setup
  let typed = null;         // { id, state, logins } kept in memory until the school is up
  let slugTouched = false;
  let watching = null;      // { id, school } the job on screen
  let watchTimer = null;

  const toSlug = (s) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 22).replace(/-+$/, '');
  const host = String(location.hostname || '').split('.').slice(1).join('.');
  function showAddress() { const s = $('n-slug').value; $('n-address').textContent = s ? s + '.' + host : ''; }
  function showKind() { for (const el of document.querySelectorAll('[data-kind]')) el.hidden = el.dataset.kind !== $('n-kind').value; }
  function clearPasswords() { for (const k of ['owner', 'superadmin', 'developer']) { $('n-' + k + '-pass').value = ''; $('n-' + k + '-pass2').value = ''; } }
  function openNew(school) {
    setupFor = school ? school.id : null;
    $('new-form').reset(); slugTouched = false; $('new-error').textContent = '';
    $('new-details').hidden = Boolean(school);
    $('new-go').textContent = school ? 'Finish setup of ' + school.name : 'Create school';
    // The owner's usual superadmin and developer emails, as the pilot has them.
    const pilot = known.find((s) => s.pilot);
    const usual = ((lastRows.find((r) => pilot && r.id === pilot.id) || {}).logins) || {};
    for (const k of ['superadmin', 'developer']) if (usual[k] && usual[k].includes('@') && !usual[k].includes('*')) $('n-' + k + '-email').value = usual[k];
    showAddress(); showKind(); $('new-form').hidden = false; $('welcome').hidden = true;
    (school ? $('n-kind') : $('n-name')).focus();
  }
  $('new-open').onclick = () => openNew(null);
  $('new-cancel').onclick = () => { clearPasswords(); $('new-form').hidden = true; };
  $('n-name').oninput = () => { if (!slugTouched) { $('n-slug').value = toSlug($('n-name').value); showAddress(); } };
  $('n-slug').oninput = () => { slugTouched = true; showAddress(); };
  $('n-kind').onchange = showKind;

  function readState() {
    const kind = $('n-kind').value; const state = { kind, tier: $('n-tier').value };
    // A date means the end of that day in Nairobi (a gift), or its start (a payment).
    if (kind === 'gift' && val('n-until')) state.until = Date.parse(val('n-until') + 'T23:59:59+03:00');
    if (kind === 'trial') state.days = Number(val('n-days'));
    if (kind === 'paid') {
      state.months = Number(val('n-months')); state.amountKes = Number(val('n-amount')); state.method = $('n-method').value;
      if (val('n-code')) state.code = val('n-code');
      if (val('n-note')) state.note = val('n-note');
      if (val('n-paidat')) state.paidAt = Date.parse(val('n-paidat') + 'T00:00:00+03:00');
    }
    return state;
  }
  function readLogins() {
    const out = {};
    for (const k of ['owner', 'superadmin', 'developer']) out[k] = { email: val('n-' + k + '-email'), password: $('n-' + k + '-pass').value, passwordAgain: $('n-' + k + '-pass2').value };
    return out;
  }
  $('new-form').onsubmit = async (e) => {
    e.preventDefault(); $('new-error').textContent = '';
    const state = readState(); const logins = readLogins();
    $('new-go').disabled = true;
    try {
      if (setupFor) {
        const r = await reply(await post('/api/schools/setup', { id: setupFor, state, logins }));
        if (!r.ok) { $('new-error').textContent = why(r); return; }
        clearPasswords(); $('new-form').hidden = true; showWelcome(r.j.welcome); await refreshAll(); return;
      }
      const r = await reply(await post('/api/schools/new', {
        name: val('n-name'), slug: val('n-slug'), state, logins,
        contact: { person: val('n-person'), phone: val('n-phone'), email: val('n-email'), location: val('n-location') },
      }));
      if (!r.ok) { $('new-error').textContent = why(r); return; }
      typed = { id: r.j.school.id, state, logins };
      clearPasswords(); $('new-form').hidden = true;
      watch(r.j.job, r.j.school.name);
      await refreshAll();
    } finally { $('new-go').disabled = false; }
  };

  function drawJob(job) {
    $('progress-title').textContent = (JOB[job.kind] || 'Job') + (watching.school ? ': ' + watching.school : '');
    const steps = job.steps || [];
    const mine = job.kind === 'provision' && typed && typed.id === job.schoolId;
    let line = JOB_STATE[job.state] || job.state;
    if (job.state === 'waiting') line = (job.dispatch && job.dispatch.message) || 'Waiting.';
    else if (job.state === 'failed') line = 'Failed at ' + (job.failedAt || 'the start') + '.';
    else if (job.state === 'running') line = 'Running. This takes about 10 minutes; leaving the page is safe' + (mine ? ', but you would type the logins again.' : '.');
    else if (job.state === 'done' && job.kind === 'provision') line = mine ? 'The school is up. Finishing its setup…' : 'The school is up. Use "Finish setup" on it to give it its logins.';
    $('progress-state').textContent = line;
    $('progress-state').className = job.state === 'failed' ? 'bad' : job.state === 'done' ? 'ok' : '';
    const ol = $('progress-steps'); ol.textContent = '';
    for (const s of steps) {
      if (s.step === 'done') continue;
      const li = document.createElement('li');
      li.textContent = s.step + ': ' + ({ ok: 'done', skipped: 'already done', running: 'working…', failed: 'failed' }[s.status] || s.status) + (s.detail && s.status !== 'skipped' ? ' (' + s.detail + ')' : '');
      if (s.status === 'failed') li.className = 'bad';
      ol.appendChild(li);
    }
    $('progress-retry').hidden = !job.retryable;
    $('progress').hidden = false;
  }
  function watch(job, school) { watching = { id: job.id, school, setupTries: 0 }; clearTimeout(watchTimer); drawJob(job); watchTimer = setTimeout(tick, 5000); }
  function unwatch() { clearTimeout(watchTimer); watching = null; }
  async function tick() {
    if (!watching) return;
    const id = watching.id; let next = 5000;
    try {
      const r = await reply(await fetch('/api/jobs?id=' + encodeURIComponent(id), { credentials: 'same-origin' }));
      if (!watching || watching.id !== id) return;
      if (r.status === 401) { unwatch(); typed = null; show(false); return; }
      if (r.ok && r.j.job) {
        drawJob(r.j.job);
        if (r.j.job.state === 'done') {
          if (r.j.job.kind !== 'provision' || !typed || typed.id !== r.j.job.schoolId) { unwatch(); await refreshAll(); return; }
          if (await finishTyped()) return;
          next = 10000;
        }
      }
    } catch { /* try again */ }
    if (watching && watching.id === id) watchTimer = setTimeout(tick, next);
  }
  // Sends the typed logins to the school now that it is up. True when there is nothing left to try.
  async function finishTyped() {
    const r = await reply(await post('/api/schools/setup', typed));
    if (r.ok) { typed = null; unwatch(); $('progress').hidden = true; showWelcome(r.j.welcome); await refreshAll(); return true; }
    watching.setupTries += 1;
    if (r.j.error && r.j.error.code === 'not_ready' && watching.setupTries < 18) return false;
    const s = known.find((k) => k.id === typed.id) || { id: typed.id, name: watching.school };
    typed = null; unwatch(); openNew(s); $('new-error').textContent = 'The setup was not accepted: ' + why(r); return true;
  }
  $('progress-close').onclick = () => { $('progress').hidden = true; };
  $('progress-retry').onclick = async () => {
    if (!watching) return;
    $('progress-retry').hidden = true;
    const r = await reply(await post('/api/jobs/retry', { id: watching.id }));
    if (r.j.job) drawJob(r.j.job); else $('progress-state').textContent = why(r);
  };

  function showWelcome(w) {
    const box = $('welcome'); box.textContent = '';
    const add = (tag, text) => { const el = document.createElement(tag); el.textContent = text; box.appendChild(el); return el; };
    add('h2', w.name + ' is ready');
    add('p', 'School link: ' + w.link); add('p', 'Superadmin: ' + w.superadminLink);
    add('p', 'School owner signs in as ' + w.ownerEmail + ', with the password you typed.');
    add('p', 'Superadmin: ' + w.superadminEmail + '. Developer: ' + w.developerEmail + '.');
    add('p', 'Plan: ' + w.plan);
    add('p', 'First steps for the school owner:');
    const ol = add('ol', ''); for (const s of w.firstSteps) { const li = document.createElement('li'); li.textContent = s; ol.appendChild(li); }
    add('p', 'Shown once. Copy what you need.').className = 'muted';
    box.hidden = false;
  }

  // One school in the list: its name, state and link, then its buttons.
  function schoolRow(s) {
    const li = document.createElement('li');
    const who = document.createElement('div'); who.className = 'who';
    const name = document.createElement('strong'); name.textContent = s.name; who.appendChild(name);
    const tag = (text, cls) => { const b = document.createElement('span'); b.className = 'badge ' + cls; b.textContent = text; who.appendChild(b); who.appendChild(document.createTextNode(' ')); };
    tag(STATE[s.status] || 'Ready', s.status || 'ready');
    if (s.pilot) tag('Pilot', '');
    const a = document.createElement('a'); a.href = s.url; a.textContent = s.url.replace('https://', ''); a.target = '_blank'; a.rel = 'noopener noreferrer'; who.appendChild(a);
    li.appendChild(who);

    const acts = document.createElement('div'); acts.className = 'acts'; li.appendChild(acts);
    const add = (text, cls, fn, hint) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = cls; b.textContent = text; b.onclick = fn;
      b.setAttribute('aria-label', text + ': ' + s.name); if (hint) b.title = hint;
      acts.appendChild(b);
    };
    if (s.status === 'provisioning' && !s.pilot) add('Finish setup', '', () => openNew(s));
    add('Edit', 'plain', () => openEdit(s));
    add('Logins', 'plain', () => openLogins(s));
    if (!s.pilot && s.workerName && (s.status === 'ready' || s.status === 'suspended')) {
      add('Roll back', 'plain', async () => {
        if (!confirm('Put ' + s.name + ' back on its previous version?')) return;
        await startFleet({ action: 'rollback', id: s.id }, s.name);
      }, 'Back to the version before the last update');
    }
    add(s.status === 'suspended' ? 'Reactivate' : 'Suspend', 'plain', () => openSuspend(s));
    add('Remove from list', 'plain', async () => {
      if (!confirm('Take ' + s.name + ' off this list? The school itself keeps running, and you can no longer manage or delete it from here.')) return;
      await post('/api/registry', { action: 'remove', id: s.id }); await refreshAll();
    }, 'Only takes it off this list; the school keeps running');
    add('Delete…', 'plain risky', () => openDelete(s), 'Deletes the school and all its data');
    return li;
  }
  let starting = false; // a double click sends one request
  async function startFleet(body, school) {
    if (starting) return;
    starting = true; $('fleet-go').disabled = true;
    try { await sendFleet(body, school); } finally { starting = false; $('fleet-go').disabled = false; }
  }
  async function sendFleet(body, school) {
    const r = await reply(await post('/api/fleet', body));
    $('jobs-note').className = r.j.job ? '' : 'bad';
    $('jobs-note').textContent = r.j.job ? r.j.message : why(r);
    if (r.j.job) { watch(r.j.job, school); await loadJobs(); }
  }
  $('fleet-go').onclick = async () => {
    if (!confirm('Send the version the pilot runs to every other school now?')) return;
    await startFleet({ action: 'release' }, '');
  };

  async function loadJobs() {
    const res = await fetch('/api/jobs', { credentials: 'same-origin' });
    if (!res.ok) return;
    const jobs = (await res.json()).jobs || [];
    const body = $('jobs-rows'); body.textContent = '';
    const nameOf = (id) => (known.find((k) => k.id === id) || {}).name;
    for (const j of jobs.slice(0, 20)) {
      const school = j.kind === 'fleet' ? (j.targets || []).map((t) => nameOf(t) || '(gone)').join(', ') : (nameOf(j.schoolId) || '(no longer listed)');
      const last = (j.steps || []).filter((s) => s.step !== 'done').slice(-1)[0];
      const tr = document.createElement('tr');
      cell(tr, new Date(j.createdAt).toLocaleString()); cell(tr, j.kind === 'fleet' && j.mode === 'rollback' ? 'Roll back' : JOB[j.kind] || j.kind); cell(tr, school);
      cell(tr, JOB_STATE[j.state] || j.state, j.state === 'failed' ? 'bad' : j.state === 'done' ? 'ok' : j.state === 'waiting' ? 'warn' : '');
      cell(tr, last ? last.step + (last.detail ? ': ' + last.detail : '') : (j.dispatch && !j.dispatch.ok ? j.dispatch.message : ''));
      const td = document.createElement('td');
      const view = document.createElement('button'); view.className = 'link'; view.textContent = 'View'; view.onclick = () => { watch(j, school); $('progress').scrollIntoView(); };
      td.appendChild(view); tr.appendChild(td); body.appendChild(tr);
    }
    if (!jobs.length) { const tr = document.createElement('tr'); cell(tr, 'No jobs yet.').colSpan = 6; body.appendChild(tr); }
  }
`;
