/* Owner controls, shared by the paper and the Business page (UI only: no stories or sources are shared).
   The repository owner pastes a GitHub fine-grained token that is limited to this repo's Actions.
   It is kept only in this browser's localStorage and is sent only to api.github.com.
   Browsers without a key never see the "Collect now" button. */
const STORE = 'sl.ownerToken';
const API = 'https://api.github.com';
const WORKFLOW = 'update.yml';

export const getToken = () => { try { return localStorage.getItem(STORE) || ''; } catch { return ''; } };
const setToken = (t) => { try { t ? localStorage.setItem(STORE, t) : localStorage.removeItem(STORE); } catch { /* private mode */ } };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function gh(repo, token, path, init = {}) {
  return fetch(`${API}/repos/${repo}${path}`, {
    ...init,
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
}
const SHORT = { 401: 'Collect failed: key expired or revoked', 403: 'Collect failed: key lacks Actions access', 404: 'Collect failed: key lacks Actions access' };
const fail = (status) => ({ ok: false, message: explain(status), short: SHORT[status] || `Collect failed: GitHub ${status}` });
function explain(status) {
  if (status === 401) return 'GitHub rejected the key. It may have expired or been revoked.';
  if (status === 403 || status === 404) return 'This key cannot run workflows on this repository. It needs “Actions: Read and write” on Silicon-Ledger.';
  return `GitHub answered ${status}. Try again in a minute.`;
}

/** Start a collection run. Returns {ok, already, message}. */
export async function startCollection(repo) {
  const token = getToken();
  if (!token) return { ok: false, message: 'No owner key in this browser.', short: 'No owner key in this browser' };
  try {
    // If a manual collection is already queued or running, just wait for that one.
    // Scheduled runs are ignored: most of them only check the time and collect nothing.
    const runs = await gh(repo, token, `/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=5`);
    if (!runs.ok) return fail(runs.status);
    const { workflow_runs: list = [] } = await runs.json();
    if (list.some((r) => r.status !== 'completed' && r.event === 'workflow_dispatch')) return { ok: true, already: true };
    const r = await gh(repo, token, `/actions/workflows/${WORKFLOW}/dispatches`, { method: 'POST', body: JSON.stringify({ ref: 'main' }) });
    return r.status === 204 ? { ok: true } : fail(r.status);
  } catch {
    return { ok: false, message: 'Could not reach GitHub. Check your connection.', short: 'Collect failed: GitHub unreachable' };
  }
}

/* ---------- Owner access dialog ---------- */
function dialogHTML(repo) {
  const has = !!getToken();
  return `
  <form method="dialog" class="owner-card">
    <h2>Owner access</h2>
    <p>${has
      ? 'A key is saved in this browser, so the <b>⚡ Collect now</b> button is shown in the header.'
      : 'Paste a GitHub key here to get a one-click <b>⚡ Collect now</b> button. The key is saved only in this browser and is sent only to GitHub.'}</p>
    ${has ? '' : `
    <ol class="owner-steps">
      <li>Open <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">GitHub → new fine-grained token</a>.</li>
      <li>Name it e.g. “Silicon Ledger button” and pick an expiry.</li>
      <li><b>Repository access:</b> Only select repositories → <b>${esc(repo.split('/')[1] || repo)}</b>.</li>
      <li><b>Permissions → Repository permissions → Actions:</b> Read and write. Leave everything else off.</li>
      <li>Generate it, copy it, and paste it below.</li>
    </ol>
    <label class="field"><span>GitHub key</span>
      <input type="password" id="ownerKey" autocomplete="off" spellcheck="false" placeholder="github_pat_…"></label>`}
    <p class="owner-status mono" id="ownerStatus" role="status" aria-live="polite"></p>
    <div class="owner-actions">
      ${has
        ? '<button type="button" class="btn secondary" data-owner="test">Test key</button><button type="button" class="btn secondary" data-owner="remove">Remove key</button>'
        : '<button type="button" class="btn" data-owner="save">Save &amp; test</button>'}
      <button type="submit" class="btn secondary">Close</button>
    </div>
    <p class="owner-foot mono">Or run it on <a href="https://github.com/${esc(repo)}/actions/workflows/${WORKFLOW}" target="_blank" rel="noopener">GitHub</a> without a key.</p>
  </form>`;
}

async function check(repo, token) {
  try {
    const r = await gh(repo, token, `/actions/workflows/${WORKFLOW}`);
    return r.ok ? { ok: true } : { ok: false, message: explain(r.status) };
  } catch {
    return { ok: false, message: 'Could not reach GitHub. Check your connection.' };
  }
}

/**
 * Wire the owner controls.
 * @param {object} o
 * @param {string} o.repo         "owner/name"
 * @param {Function} o.onCollect  called when the header button is clicked (the page starts the run and watches)
 */
export function setupOwner({ repo, onCollect }) {
  const btn = document.getElementById('collectNow');
  const sync = () => { btn.hidden = !getToken(); };
  btn.addEventListener('click', onCollect);
  sync();

  const dlg = document.createElement('dialog');
  dlg.className = 'owner-dialog';
  dlg.setAttribute('aria-label', 'Owner access');
  document.body.appendChild(dlg);
  const open = () => { dlg.innerHTML = dialogHTML(repo); dlg.showModal(); dlg.querySelector('#ownerKey')?.focus(); };
  document.getElementById('ownerOpen')?.addEventListener('click', open);

  dlg.addEventListener('click', async (e) => {
    if (e.target === dlg) { dlg.close(); return; } // click on the backdrop
    const act = e.target.closest('[data-owner]')?.dataset.owner;
    if (!act) return;
    const status = dlg.querySelector('#ownerStatus');
    if (act === 'remove') { setToken(''); sync(); open(); dlg.querySelector('#ownerStatus').textContent = 'Key removed from this browser.'; return; }
    const token = act === 'save' ? dlg.querySelector('#ownerKey').value.trim() : getToken();
    if (!token) { status.textContent = 'Paste the key first.'; return; }
    status.textContent = 'Checking with GitHub…';
    const res = await check(repo, token);
    if (!res.ok) { status.textContent = res.message; return; }
    if (act === 'save') { setToken(token); sync(); open(); }
    dlg.querySelector('#ownerStatus').textContent = 'Key works. Use ⚡ Collect now in the header.';
  });
}
