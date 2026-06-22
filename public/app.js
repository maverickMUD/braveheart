let allEmails = [];
let currentFilter = 'ALL';

const PRIORITY_STYLES = {
  HOT:  { border: 'border-red-700',    badge: 'bg-red-900 text-red-300',      label: '🔥 HOT'  },
  HIGH: { border: 'border-orange-700', badge: 'bg-orange-900 text-orange-300', label: '⚡ HIGH' },
  MED:  { border: 'border-yellow-700', badge: 'bg-yellow-900 text-yellow-300', label: '· MED'  },
  LOW:  { border: 'border-gray-800',   badge: 'bg-gray-800 text-gray-500',    label: 'LOW'     },
};

const SOURCE_LABELS = {
  gmail:             { label: 'Gmail',  style: 'bg-blue-900 text-blue-300'    },
  vinsolutions_lead: { label: 'Lead',   style: 'bg-green-900 text-green-300'  },
  vinsolutions_text: { label: 'Text',   style: 'bg-purple-900 text-purple-300'},
};

function fmt(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function scoreBar(score, color) {
  return `<div class="flex items-center gap-1.5">
    <div class="w-20 bg-gray-800 rounded-full h-1.5">
      <div class="h-1.5 rounded-full ${color}" style="width:${Math.max(2, score)}%"></div>
    </div>
    <span class="text-xs text-gray-400 w-6">${score}</span>
  </div>`;
}

// Mirrors isDraftable() in drafter.js
// CRM alert emails (VinSolutions, Medallia) are allowed when a draft exists —
// the server already extracted the customer address; just check has_pending_draft.
function isDraftable(email) {
  const addr = (email.from_address ?? '').toLowerCase();
  // CRM/alert senders: allow if the backend already created a draft for the customer
  const isCrmSender =
    addr.includes('medallia') || addr.includes('dealersocket') || addr.includes('vinsolutions') ||
    addr.startsWith('no-reply') || addr.startsWith('noreply') || addr.startsWith('donotreply');
  if (isCrmSender) return email.has_pending_draft === true; // only show badge if draft exists
  if (addr.includes('@wallaceautogroup.net')) return false;
  if (!addr.includes('@')) return false;
  return true;
}

function isUnread(email) {
  return !email.read_at;
}

function renderCard(email) {
  const r = email.ranking ?? {};
  const p = PRIORITY_STYLES[r.priority_label] ?? PRIORITY_STYLES.LOW;
  const src = SOURCE_LABELS[email.source] ?? { label: email.source, style: 'bg-gray-800 text-gray-400' };
  const unread = isUnread(email);

  const leadBadge = r.is_sales_lead
    ? '<span class="bg-green-900 text-green-300 text-xs px-1.5 py-0.5 rounded">$ Lead</span>' : '';

  const newBadge = unread
    ? '<span class="bg-indigo-600 text-white text-xs px-1.5 py-0.5 rounded font-bold animate-pulse">NEW</span>' : '';

  const internal = (email.from_address ?? '').toLowerCase().includes('@wallaceautogroup.net');

  let draftBadge = '';
  if (email.has_pending_draft) {
    draftBadge = internal
      ? '<span class="bg-gray-700 text-gray-300 text-xs px-1.5 py-0.5 rounded font-semibold">✏ Draft</span>'
      : '<span class="bg-purple-900 text-purple-300 text-xs px-1.5 py-0.5 rounded font-semibold">✏ Draft Ready</span>';
  } else if (email.has_service_recovery) {
    draftBadge = '<span class="bg-yellow-900 text-yellow-300 text-xs px-1.5 py-0.5 rounded font-semibold">⭐ Recovery</span>';
  }

  const unreadStyle = unread ? 'bg-gray-900 ring-1 ring-indigo-800/60' : 'bg-gray-900/60';
  const subjectStyle = unread ? 'font-semibold text-white' : 'font-medium text-gray-300';

  return `
  <div class="border ${p.border} ${unreadStyle} rounded-xl p-4 cursor-pointer hover:brightness-110 transition"
       onclick="openDetail('${email.id}')">
    <div class="flex items-start justify-between gap-4">
      <div class="flex-1 min-w-0">
        <div class="flex items-center gap-2 mb-1 flex-wrap">
          <span class="text-xs font-bold px-2 py-0.5 rounded ${p.badge}">${p.label}</span>
          <span class="text-xs px-1.5 py-0.5 rounded ${src.style}">${src.label}</span>
          ${leadBadge}
          ${newBadge}
          ${draftBadge}
          <span class="text-xs text-gray-600 ml-auto">${fmt(email.received_at)}</span>
        </div>
        <div class="${subjectStyle} text-sm truncate">${email.subject || '(no subject)'}</div>
        <div class="text-xs text-gray-500 truncate">${email.from_name || ''} ${email.from_address ? '&lt;' + email.from_address + '&gt;' : ''}</div>
        ${r.ai_summary ? `<p class="text-sm text-gray-300 mt-2 line-clamp-2">${r.ai_summary}</p>` : ''}
        ${r.suggested_action ? `<p class="text-xs text-blue-400 mt-1">→ ${r.suggested_action}</p>` : ''}
      </div>
      <div class="flex-shrink-0 text-right space-y-1">
        ${scoreBar(r.importance_score ?? 0, 'bg-blue-500')}
        ${scoreBar(r.urgency_score ?? 0, 'bg-orange-500')}
        <div class="text-xs text-gray-700">imp / urg</div>
      </div>
    </div>
  </div>`;
}

function sortEmails(emails) {
  // Unread first, then newest first within each read bucket
  return [...emails].sort((a, b) => {
    const aUnread = isUnread(a) ? 1 : 0;
    const bUnread = isUnread(b) ? 1 : 0;
    if (aUnread !== bUnread) return bUnread - aUnread;
    return new Date(b.received_at ?? 0) - new Date(a.received_at ?? 0);
  });
}

function renderList() {
  const list = document.getElementById('email-list');
  const filtered = currentFilter === 'ALL'
    ? allEmails
    : allEmails.filter(e => e.ranking?.priority_label === currentFilter);

  const sorted = sortEmails(filtered);

  if (sorted.length === 0) {
    list.innerHTML = `<div class="text-center text-gray-600 py-20">No ${currentFilter === 'ALL' ? '' : currentFilter + ' '}emails ranked yet.</div>`;
    return;
  }
  list.innerHTML = sorted.map(renderCard).join('');
}

function setFilter(f) {
  currentFilter = f;
  document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('text-white', 'underline'));
  const el = document.getElementById('tab-' + f);
  if (el) el.classList.add('text-white', 'underline');
  renderList();
}

async function markAllRead() {
  const btn = document.getElementById('mark-all-read-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Marking...'; }

  try {
    await fetch('/api/emails/mark-all-read', { method: 'POST' });
    // Update local state immediately — no full reload needed
    allEmails.forEach(e => { if (!e.read_at) e.read_at = new Date().toISOString(); });
    renderList();
    updateUnreadBadge(0);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Mark All Read'; }
  }
}

function updateUnreadBadge(count) {
  const badge = document.getElementById('unread-badge');
  const btn = document.getElementById('mark-all-read-btn');
  if (badge) {
    badge.textContent = count > 0 ? `${count} new` : '';
    badge.classList.toggle('hidden', count === 0);
  }
  if (btn) btn.classList.toggle('hidden', count === 0);
}

async function loadSummary() {
  try {
    const s = await fetch('/api/emails/summary').then(r => r.json());
    ['HOT','HIGH','MED','LOW'].forEach(p => {
      const el = document.getElementById('count-' + p);
      if (el) el.textContent = s[p] ?? 0;
    });
    document.getElementById('count-total').textContent = s.total ?? 0;
    document.getElementById('count-leads').textContent = s.sales_leads ?? 0;
    updateUnreadBadge(s.unread ?? 0);
  } catch {}
}

async function loadEmails() {
  try {
    const data = await fetch('/api/emails?limit=2000').then(r => r.json());
    allEmails = Array.isArray(data) ? data : [];
    renderList();
    await loadSummary();
    document.getElementById('last-updated').textContent = 'Updated ' + new Date().toLocaleTimeString();
  } catch (err) {
    document.getElementById('email-list').innerHTML =
      `<div class="text-center text-red-400 py-20">Failed to load: ${err.message}</div>`;
  }
}

// ─── Detail Panel ─────────────────────────────────────────────────────────────

function renderServiceRecoveryFlag(actions) {
  const flag = actions.find(a => a.action_type === 'flag' && a.status === 'pending' &&
    a.action_payload?.flag_type === 'service_recovery');
  if (!flag) return '';

  const p = flag.action_payload ?? {};
  const scoreColor = (p.survey_score ?? 10) <= 6 ? 'text-red-400' : 'text-yellow-400';

  return `
  <div class="border border-yellow-800 bg-yellow-950/30 rounded-xl p-4 space-y-3">
    <div class="text-xs text-yellow-400 uppercase tracking-wide font-semibold">⭐ Medallia — Service Recovery Needed</div>
    <div class="grid grid-cols-2 gap-2 text-sm">
      <div>
        <div class="text-xs text-gray-500 mb-0.5">Customer</div>
        <div class="text-gray-200 font-medium">${p.customer_name ?? '—'}</div>
      </div>
      <div>
        <div class="text-xs text-gray-500 mb-0.5">Vehicle</div>
        <div class="text-gray-200">${p.vehicle ?? '—'}</div>
      </div>
      <div>
        <div class="text-xs text-gray-500 mb-0.5">LTR Score</div>
        <div class="${scoreColor} font-bold text-lg">${p.survey_score ?? '?'}<span class="text-xs text-gray-500 font-normal">/10</span></div>
      </div>
      <div>
        <div class="text-xs text-gray-500 mb-0.5">Alert</div>
        <div class="text-gray-400 text-xs">${p.alert_type ?? '—'}</div>
      </div>
    </div>
    <div class="bg-yellow-900/20 rounded-lg px-3 py-2 text-xs text-yellow-300">
      🔍 Look up <strong>${p.customer_name ?? 'this customer'}</strong> in VinSolutions to get their contact info, then call or email them directly.
    </div>
    <button onclick="dismissAction('${flag.id}')"
      class="w-full px-4 bg-gray-800 hover:bg-gray-700 text-gray-400 text-sm py-2 rounded-lg transition">
      Mark Resolved
    </button>
  </div>`;
}

function renderDraftSection(actions) {
  const serviceRecovery = renderServiceRecoveryFlag(actions);
  const draft = actions.find(a => a.action_type === 'reply_draft' && a.status === 'pending');
  if (!draft) return serviceRecovery;

  const p = draft.action_payload ?? {};

  // CRM alert banner — show when draft is addressed to an extracted customer
  let alertBanner = '';
  if (p.is_alert) {
    const pills = [];
    if (p.alert_vehicle) pills.push(`<span class="bg-indigo-900 text-indigo-300 text-xs px-2 py-0.5 rounded">🚗 ${p.alert_vehicle}</span>`);
    if (p.alert_phone)   pills.push(`<span class="bg-gray-800 text-gray-300 text-xs px-2 py-0.5 rounded">📞 ${p.alert_phone}</span>`);
    if (p.is_medallia)   pills.push(`<span class="bg-yellow-900 text-yellow-300 text-xs px-2 py-0.5 rounded">⭐ Medallia${p.survey_score !== null ? ' · ' + p.survey_score + '/10' : ''}</span>`);
    alertBanner = `
    <div class="bg-indigo-950/60 border border-indigo-800/50 rounded-lg px-3 py-2 text-xs text-indigo-300 flex items-center gap-2 flex-wrap">
      <span class="font-semibold">📧 CRM Alert → drafted to customer:</span>
      ${pills.join('')}
    </div>`;
  }

  const toDisplay = p.to_name ? `${p.to_name} &lt;${p.to}&gt;` : (p.to ?? '');

  return `
  <div class="border border-blue-800 bg-blue-950/40 rounded-xl p-4 space-y-3">
    <div class="flex items-center justify-between">
      <div class="text-xs text-blue-400 uppercase tracking-wide font-semibold">AI Draft Reply — Pending Your Approval</div>
    </div>
    ${alertBanner}
    <div class="text-xs text-gray-400">To: <span class="text-gray-200">${toDisplay}</span></div>
    <div class="text-xs text-gray-400">Subject: <span class="text-gray-200">${p.subject ?? ''}</span></div>
    <pre class="bg-gray-900 rounded-lg p-3 text-sm text-gray-300 whitespace-pre-wrap leading-relaxed">${p.body ?? ''}</pre>
    <div class="flex gap-3 pt-1">
      <button onclick="approveDraft('${draft.id}')"
        class="flex-1 bg-green-700 hover:bg-green-600 text-white text-sm font-medium py-2 rounded-lg transition">
        ✓ Approve — Send to Gmail Drafts
      </button>
      <button onclick="dismissAction('${draft.id}')"
        class="px-4 bg-gray-800 hover:bg-gray-700 text-gray-400 text-sm py-2 rounded-lg transition">
        Dismiss
      </button>
    </div>
  </div>`;
}

async function approveDraft(actionId) {
  const btn = document.querySelector(`button[onclick="approveDraft('${actionId}')"]`);
  if (btn) { btn.disabled = true; btn.textContent = 'Sending to Drafts...'; }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25_000);

  try {
    const res = await fetch(`/api/actions/${actionId}/approve`, {
      method: 'POST',
      signal: controller.signal,
    });
    clearTimeout(timer);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? 'Unknown error');

    const draftEl = btn?.closest('.border-blue-800');
    if (draftEl) {
      draftEl.innerHTML = `<div class="text-green-400 text-sm py-2 text-center">✓ Draft saved to Gmail Drafts. Open Gmail to review and send.</div>`;
    }
  } catch (err) {
    clearTimeout(timer);
    if (btn) { btn.disabled = false; btn.textContent = '✓ Approve — Send to Gmail Drafts'; }
    const msg = err.name === 'AbortError'
      ? 'Request timed out — check server connection and try again.'
      : err.message;
    alert('Failed: ' + msg);
  }
}

async function dismissAction(actionId) {
  try {
    await fetch(`/api/actions/${actionId}/dismiss`, { method: 'POST' });
    const draftEl = document.querySelector(`button[onclick="dismissAction('${actionId}')"]`)?.closest('.border-blue-800');
    if (draftEl) draftEl.remove();
  } catch (err) {
    alert('Failed to dismiss: ' + err.message);
  }
}

async function openDetail(id) {
  const panel = document.getElementById('detail-panel');
  const content = document.getElementById('detail-content');
  content.innerHTML = '<div class="text-gray-500 text-center py-10">Loading...</div>';
  panel.classList.remove('hidden');

  // Mark as read immediately (optimistic update)
  const local = allEmails.find(e => e.id === id);
  if (local && !local.read_at) {
    local.read_at = new Date().toISOString();
    renderList();
    fetch(`/api/emails/${id}/read`, { method: 'POST' }).catch(() => {});
    // Refresh unread count
    const unread = allEmails.filter(e => !e.read_at).length;
    updateUnreadBadge(unread);
  }

  try {
    const email = await fetch(`/api/emails/${id}`).then(r => r.json());
    window._detailEmail = email;   // stash for the GM CTA author
    const r = email.ranking ?? {};
    const p = PRIORITY_STYLES[r.priority_label] ?? PRIORITY_STYLES.LOW;
    const actions = email.actions ?? [];

    content.innerHTML = `
    <div class="space-y-4">
      <div class="flex items-center gap-2 flex-wrap">
        <span class="text-sm font-bold px-2 py-1 rounded ${p.badge}">${p.label}</span>
        ${r.is_sales_lead ? '<span class="bg-green-900 text-green-300 text-xs px-2 py-1 rounded">$ Sales Lead</span>' : ''}
      </div>
      <h2 class="text-lg font-semibold">${email.subject || '(no subject)'}</h2>
      <div class="text-sm text-gray-400">From: ${email.from_name || ''} &lt;${email.from_address || ''}&gt;</div>
      <div class="text-xs text-gray-600">${fmt(email.received_at)} · ${email.source}</div>
      ${email.from_address && !(email.from_address || '').toLowerCase().includes('@wallaceautogroup.net') ? `
      <button onclick="draftGmCtaFromDetail(this)"
        class="text-xs px-3 py-1.5 bg-mazda-red hover:bg-red-700 text-white rounded-lg font-semibold transition">
        ✍ Draft GM CTA — inventory-aware
      </button>` : ''}

      ${r.ai_summary ? `
      <div class="bg-gray-800 rounded-lg p-4">
        <div class="text-xs text-gray-500 mb-1 uppercase tracking-wide">AI Summary</div>
        <p class="text-sm text-gray-200">${r.ai_summary}</p>
      </div>` : ''}

      ${r.suggested_action ? `
      <div class="bg-gray-800 rounded-lg p-4">
        <div class="text-xs text-gray-500 mb-1 uppercase tracking-wide">Suggested Action</div>
        <p class="text-sm text-blue-300">→ ${r.suggested_action}</p>
      </div>` : ''}

      ${renderDraftSection(actions)}

      ${r.market_context ? `
      <div class="bg-gray-800 rounded-lg p-4">
        <div class="text-xs text-gray-500 mb-1 uppercase tracking-wide">Market Context</div>
        <p class="text-sm text-gray-400">${r.market_context}</p>
      </div>` : ''}

      <div class="flex gap-4 text-sm">
        <div class="flex-1 bg-gray-800 rounded-lg p-3 text-center">
          <div class="text-2xl font-bold text-blue-400">${r.importance_score ?? '—'}</div>
          <div class="text-xs text-gray-500 mt-1">Importance</div>
        </div>
        <div class="flex-1 bg-gray-800 rounded-lg p-3 text-center">
          <div class="text-2xl font-bold text-orange-400">${r.urgency_score ?? '—'}</div>
          <div class="text-xs text-gray-500 mt-1">Urgency</div>
        </div>
      </div>

      <div>
        <div class="text-xs text-gray-500 mb-2 uppercase tracking-wide">Email Body</div>
        <pre class="bg-gray-800 rounded-lg p-4 text-xs text-gray-400 whitespace-pre-wrap overflow-auto max-h-60">${(email.body_text || '(no body)').slice(0, 3000)}</pre>
      </div>
    </div>`;
  } catch (err) {
    content.innerHTML = `<div class="text-red-400">Failed to load: ${err.message}</div>`;
  }
}

function closeDetail(e) {
  if (!e || e.target === document.getElementById('detail-panel')) {
    document.getElementById('detail-panel').classList.add('hidden');
  }
}

document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDetail(); });

// ─── View Toggle ──────────────────────────────────────────────────────────────

let currentView = 'emails';

function showView(view) {
  currentView = view;

  const panels = {
    emails:    document.getElementById('email-list'),
    pipeline:  document.getElementById('pipeline-panel'),
    sales:     document.getElementById('sales-panel'),
    equity:    document.getElementById('equity-panel'),
    inventory: document.getElementById('inventory-panel'),
  };
  const filterBar   = document.getElementById('filter-bar');
  const emailsTools = document.getElementById('emails-header-tools');

  // Hide all panels + email-only chrome
  Object.values(panels).forEach(el => el?.classList.add('hidden'));
  filterBar?.classList.add('hidden');
  emailsTools?.classList.add('hidden');

  // Reset all nav buttons
  ['emails', 'pipeline', 'sales', 'equity', 'inventory'].forEach(v => {
    const btn = document.getElementById(`view-${v}-btn`);
    btn?.classList.remove('bg-gray-700', 'text-white');
    btn?.classList.add('text-gray-400');
  });

  // Show active panel
  panels[view]?.classList.remove('hidden');
  const activeBtn = document.getElementById(`view-${view}-btn`);
  activeBtn?.classList.add('bg-gray-700', 'text-white');
  activeBtn?.classList.remove('text-gray-400');

  if (view === 'emails') {
    filterBar?.classList.remove('hidden');
    emailsTools?.classList.remove('hidden');
  } else if (view === 'pipeline') {
    if (!pipelineCache) loadPipelineData();
  } else if (view === 'sales') {
    if (!salesDataCache) loadSalesData();
  } else if (view === 'equity') {
    if (!equityCache) loadEquityData();
  } else if (view === 'inventory') {
    if (!inventoryCache) loadInventoryData();
  }
}

function handleRefresh() {
  if (currentView === 'sales')    loadSalesData(true);
  else if (currentView === 'pipeline')  loadPipelineData(true);
  else if (currentView === 'equity')    loadEquityData(true);
  else if (currentView === 'inventory') loadInventoryData(true);
  else loadEmails();
}

// ─── Pipeline View ────────────────────────────────────────────────────────────

let pipelineCache      = null;
let pipelineStageFilter = null;  // null = all active

const STAGE_META = {
  appointment: { label: 'Appointment',   icon: '📅', textColor: 'text-green-400',  borderColor: 'border-green-700/60',  bgColor: 'bg-green-950/30',  badgeBg: 'bg-green-900/60' },
  working:     { label: 'Working',       icon: '🔥', textColor: 'text-yellow-400', borderColor: 'border-yellow-700/60', bgColor: 'bg-yellow-950/20', badgeBg: 'bg-yellow-900/50' },
  contacted:   { label: 'Contacted',     icon: '💬', textColor: 'text-blue-400',   borderColor: 'border-blue-700/60',   bgColor: 'bg-blue-950/20',   badgeBg: 'bg-blue-900/50' },
  new:         { label: 'New',           icon: '🆕', textColor: 'text-gray-300',   borderColor: 'border-gray-700/50',   bgColor: 'bg-gray-800/30',   badgeBg: 'bg-gray-700/60' },
  closed_won:  { label: 'Closed — Won',  icon: '✅', textColor: 'text-green-500',  borderColor: 'border-green-800',     bgColor: 'bg-green-950/20',  badgeBg: 'bg-green-900/40' },
  closed_lost: { label: 'Closed — Lost', icon: '❌', textColor: 'text-red-500',    borderColor: 'border-red-800',       bgColor: 'bg-red-950/20',    badgeBg: 'bg-red-900/40' },
};

async function loadPipelineData(forceRefresh = false) {
  if (pipelineCache && !forceRefresh) {
    renderPipeline(pipelineCache);
    return;
  }

  document.getElementById('pipeline-loading')?.classList.remove('hidden');
  document.getElementById('pipeline-list')?.classList.add('hidden');
  document.getElementById('pipeline-empty')?.classList.add('hidden');
  document.getElementById('pipeline-stats').innerHTML = '';

  try {
    const [pipelineRes, statsRes] = await Promise.all([
      fetch('/api/pipeline').then(r => r.json()),
      fetch('/api/pipeline/stats').then(r => r.json()),
    ]);

    pipelineCache = { leads: pipelineRes.leads ?? [], stats: statsRes };
    document.getElementById('pipeline-last-updated').textContent =
      'Updated ' + new Date().toLocaleTimeString();
    renderPipeline(pipelineCache);
  } catch (err) {
    document.getElementById('pipeline-loading').innerHTML =
      `<div class="text-red-400 text-sm">Failed to load pipeline: ${err.message}</div>`;
  }
}

// ─── Lead Draft Modal ─────────────────────────────────────────────────────────

async function draftLeadEmail(leadId, name, email, vehicle, btn) {
  if (!email) return;

  const origText = btn.textContent;
  btn.textContent = '⏳ Writing…';
  btn.disabled = true;

  try {
    // Build a synthetic email object the drafter can work with
    const res = await fetch('/api/pipeline/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leadId, name, email, vehicle }),
    }).then(r => r.json());

    if (res.error) throw new Error(res.error);

    // Show draft in a modal
    showLeadDraftModal({ name, email, vehicle, subject: res.subject, body: res.body });
    btn.textContent = '✓ Draft Ready';
    setTimeout(() => { btn.textContent = origText; btn.disabled = false; }, 3000);
  } catch (err) {
    btn.textContent = '⚠ Failed';
    btn.disabled = false;
    setTimeout(() => { btn.textContent = origText; }, 3000);
    console.error('[Draft]', err.message);
  }
}

function showLeadDraftModal({ name, email, vehicle, subject, body }) {
  const modal = document.getElementById('lead-draft-modal');
  if (!modal) return;
  document.getElementById('lead-draft-to').textContent    = `${name} <${email}>`;
  document.getElementById('lead-draft-vehicle').textContent = vehicle || '—';
  document.getElementById('lead-draft-subject').value = subject ?? '';
  document.getElementById('lead-draft-body').value    = body ?? '';
  modal.classList.remove('hidden');
}

function closeLeadDraftModal(e) {
  if (!e || e.target === document.getElementById('lead-draft-modal')) {
    document.getElementById('lead-draft-modal')?.classList.add('hidden');
  }
}

function copyLeadDraft() {
  const subject = document.getElementById('lead-draft-subject').value;
  const body    = document.getElementById('lead-draft-body').value;
  const to      = document.getElementById('lead-draft-to').textContent;
  const text    = `To: ${to}\nSubject: ${subject}\n\n${body}`;
  navigator.clipboard.writeText(text).then(() => {
    const btn = document.querySelector('[onclick="copyLeadDraft()"]');
    if (btn) { const o = btn.textContent; btn.textContent = '✓ Copied!'; setTimeout(() => btn.textContent = o, 2000); }
  });
}

function openGmailCompose() {
  const to      = document.getElementById('lead-draft-to').textContent.match(/<(.+)>/)?.[1] ?? '';
  const subject = encodeURIComponent(document.getElementById('lead-draft-subject').value);
  const body    = encodeURIComponent(document.getElementById('lead-draft-body').value);
  window.open(`https://mail.google.com/mail/?view=cm&to=${encodeURIComponent(to)}&su=${subject}&body=${body}`, '_blank');
}

// ─── CSV Import Modal ─────────────────────────────────────────────────────────

let pendingCSVText = null;

function openImportModal() {
  document.getElementById('import-modal')?.classList.remove('hidden');
  resetImport();
}

function closeImportModal(e) {
  if (!e || e.target === document.getElementById('import-modal')) {
    document.getElementById('import-modal')?.classList.add('hidden');
  }
}

function handleCSVDrop(e) {
  e.preventDefault();
  document.getElementById('import-dropzone')?.classList.remove('border-mazda-red');
  const file = e.dataTransfer?.files?.[0];
  if (file) readCSVFile(file);
}

function handleCSVFileInput(input) {
  const file = input.files?.[0];
  if (file) readCSVFile(file);
}

function readCSVFile(file) {
  const reader = new FileReader();
  reader.onload = async (e) => {
    pendingCSVText = e.target.result;
    await previewCSV(pendingCSVText, file.name);
  };
  reader.readAsText(file);
}

async function previewCSV(csvText, fileName) {
  const previewEl = document.getElementById('import-preview');
  const infoEl    = document.getElementById('import-preview-info');
  const tableEl   = document.getElementById('import-preview-table');
  const resultEl  = document.getElementById('import-result');

  resultEl?.classList.add('hidden');
  previewEl?.classList.remove('hidden');
  infoEl.textContent = 'Analyzing…';
  tableEl.innerHTML = '';

  try {
    const res = await fetch('/api/pipeline/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ csv: csvText, preview: true }),
    }).then(r => r.json());

    if (res.error) {
      infoEl.innerHTML = `<span class="text-red-400">⚠ ${res.error}</span>`;
      return;
    }

    infoEl.innerHTML = `
      <span class="text-green-400 font-bold">✓ ${res.count} leads detected</span>
      <span class="text-gray-500 ml-2">from <strong class="text-gray-400">${fileName}</strong></span>
      ${res.columns?.length ? `<div class="text-xs text-gray-600 mt-1">Columns mapped: ${res.columns.join(', ')}</div>` : ''}`;

    if (res.sample?.length) {
      const cols = ['customer_name', 'vehicle_interest', 'vin_status', 'salesperson', 'customer_phone', 'customer_email', 'last_activity_at'];
      const visibleCols = cols.filter(c => res.sample.some(r => r[c]));
      tableEl.innerHTML = `
        <table class="w-full text-xs text-left">
          <thead class="bg-gray-800 sticky top-0">
            <tr>${visibleCols.map(c => `<th class="px-3 py-2 text-gray-400 font-semibold whitespace-nowrap uppercase tracking-wide">${c.replace(/_/g,' ')}</th>`).join('')}</tr>
          </thead>
          <tbody class="divide-y divide-gray-800">
            ${res.sample.map((row, i) => `
              <tr class="${i % 2 === 0 ? 'bg-gray-900' : 'bg-gray-800/30'}">
                ${visibleCols.map(c => `<td class="px-3 py-2 text-gray-300 whitespace-nowrap">${row[c] ?? '<span class="text-gray-700">—</span>'}</td>`).join('')}
              </tr>`).join('')}
          </tbody>
        </table>`;
    }
  } catch (err) {
    infoEl.innerHTML = `<span class="text-red-400">⚠ ${err.message}</span>`;
  }
}

async function confirmImport() {
  if (!pendingCSVText) return;

  const btn = document.querySelector('[onclick="confirmImport()"]');
  if (btn) { btn.textContent = '⏳ Importing…'; btn.disabled = true; }

  const resultEl = document.getElementById('import-result');

  try {
    const res = await fetch('/api/pipeline/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ csv: pendingCSVText, preview: false }),
    }).then(r => r.json());

    if (!res.ok && res.error) {
      resultEl.innerHTML = `
        <div class="bg-red-950/40 border border-red-800 rounded-xl px-4 py-3 space-y-1">
          <div class="text-sm font-bold text-red-400">⚠ Import failed</div>
          <div class="text-xs text-red-300 font-mono">${res.error}</div>
          <div class="text-xs text-gray-500">${res.total} rows parsed · ${res.skipped} skipped</div>
        </div>`;
      resultEl?.classList.remove('hidden');
    } else {
      const skippedNote = res.skipped > 0
        ? `<div class="text-xs text-yellow-500">${res.skipped} rows skipped${res.error ? ` — first error: ${res.error}` : ''}</div>` : '';
      resultEl.innerHTML = `
        <div class="bg-green-950/40 border border-green-800 rounded-xl px-4 py-4 space-y-1">
          <div class="text-sm font-bold text-green-400">✓ Import complete</div>
          <div class="text-xs text-gray-400">
            ${res.inserted} new leads added · ${res.updated} updated · ${res.skipped} skipped
          </div>
          ${skippedNote}
        </div>`;
      resultEl?.classList.remove('hidden');
      document.getElementById('import-preview')?.classList.add('hidden');
      pendingCSVText = null;

      // Reload pipeline after a moment
      setTimeout(async () => {
        closeImportModal();
        pipelineCache = null;
        await loadPipelineData(true);
      }, 2000);
    }
  } catch (err) {
    resultEl.innerHTML = `<div class="bg-red-950/40 border border-red-800 rounded-xl px-4 py-3 text-sm text-red-400">⚠ ${err.message}</div>`;
    resultEl?.classList.remove('hidden');
  } finally {
    if (btn) { btn.textContent = '✓ Import All Leads'; btn.disabled = false; }
  }
}

function resetImport() {
  pendingCSVText = null;
  document.getElementById('import-preview')?.classList.add('hidden');
  document.getElementById('import-result')?.classList.add('hidden');
  document.getElementById('csv-file-input').value = '';
  document.getElementById('import-preview-info').textContent = '';
  document.getElementById('import-preview-table').innerHTML = '';
}

function renderPipeline({ leads, stats }) {
  document.getElementById('pipeline-loading')?.classList.add('hidden');

  // ── Stats bar ─────────────────────────────────────────────────────────────
  const statsEl = document.getElementById('pipeline-stats');
  const activeStages = ['appointment', 'working', 'contacted', 'new'];
  statsEl.innerHTML = activeStages.map(stage => {
    const meta  = STAGE_META[stage];
    const count = stats.byStage?.[stage] ?? 0;
    return `
    <button onclick="filterByStage('${stage}')" id="stage-stat-${stage}"
      class="bg-gray-900 border ${meta.borderColor} hover:brightness-110 rounded-xl p-3 text-center transition cursor-pointer group">
      <div class="text-xl">${meta.icon}</div>
      <div class="text-2xl font-bold ${meta.textColor} tabular-nums">${count}</div>
      <div class="text-xs text-gray-500 mt-0.5 font-semibold uppercase tracking-wide">${meta.label}</div>
    </button>`;
  }).join('');

  // ── Salesperson dropdown ───────────────────────────────────────────────────
  const spSelect = document.getElementById('pipeline-salesperson-filter');
  const salespeople = Object.keys(stats.bySalesperson ?? {}).sort();
  const currentSP = spSelect?.value ?? '';
  if (spSelect) {
    spSelect.innerHTML = '<option value="">All Salespeople</option>'
      + salespeople.map(sp => `<option value="${sp}" ${sp === currentSP ? 'selected' : ''}>${sp} (${stats.bySalesperson[sp].total})</option>`).join('');
  }

  filterPipeline();
}

function filterByStage(stage) {
  pipelineStageFilter = pipelineStageFilter === stage ? null : stage;
  // Update stage button active states
  ['appointment', 'working', 'contacted', 'new'].forEach(s => {
    const el = document.getElementById('stage-stat-' + s);
    if (!el) return;
    const meta = STAGE_META[s];
    if (s === pipelineStageFilter) {
      el.classList.add('ring-2', 'ring-offset-1', 'ring-offset-gray-950', `ring-${meta.textColor.replace('text-', '')}`);
    } else {
      el.classList.remove('ring-2', 'ring-offset-1', 'ring-offset-gray-950', `ring-${meta.textColor.replace('text-', '')}`);
    }
  });
  filterPipeline();
}

function filterPipeline() {
  if (!pipelineCache) return;

  const spFilter     = document.getElementById('pipeline-salesperson-filter')?.value ?? '';
  const searchRaw    = (document.getElementById('pipeline-search')?.value ?? '').trim().toLowerCase();
  const activeStages = ['appointment', 'working', 'contacted', 'new'];

  let leads = pipelineCache.leads.filter(l => {
    const stage = l.pipeline_stage ?? 'new';
    if (!activeStages.includes(stage)) return false;
    if (pipelineStageFilter && stage !== pipelineStageFilter) return false;
    if (spFilter && !(l.salesperson ?? '').toLowerCase().includes(spFilter.toLowerCase())) return false;
    if (searchRaw) {
      const name    = (l.customer_name    ?? '').toLowerCase();
      const vehicle = (l.vehicle_interest ?? '').toLowerCase();
      const phone   = (l.customer_phone   ?? '').toLowerCase();
      const email   = (l.customer_email   ?? '').toLowerCase();
      if (!name.includes(searchRaw) && !vehicle.includes(searchRaw) &&
          !phone.includes(searchRaw) && !email.includes(searchRaw)) return false;
    }
    return true;
  });

  const listEl  = document.getElementById('pipeline-list');
  const emptyEl = document.getElementById('pipeline-empty');

  if (leads.length === 0) {
    listEl?.classList.add('hidden');
    emptyEl?.classList.remove('hidden');
    // Customise empty message when a search is active
    const searchActive = searchRaw || spFilter || pipelineStageFilter;
    const emptyMsg = document.querySelector('#pipeline-empty .text-sm');
    if (emptyMsg) emptyMsg.textContent = searchActive ? 'No leads match your search.' : 'No active leads found.';
    return;
  }

  emptyEl?.classList.add('hidden');
  listEl?.classList.remove('hidden');

  // Result count header when search/filter is active
  const total = pipelineCache.leads.filter(l => ['appointment','working','contacted','new'].includes(l.pipeline_stage ?? 'new')).length;
  const countLine = (searchRaw || spFilter || pipelineStageFilter) && leads.length !== total
    ? `<div class="text-xs text-gray-500 mb-2">${leads.length} of ${total} leads</div>`
    : '';

  listEl.innerHTML = countLine + leads.map(lead => renderLeadCard(lead)).join('');
}

function renderLeadCard(lead) {
  const stage = lead.pipeline_stage ?? 'new';
  const meta  = STAGE_META[stage] ?? STAGE_META.new;
  const name  = lead.customer_name || 'Unknown Customer';
  const vehicle = lead.vehicle_interest || 'Vehicle TBD';
  // Entity-encode the JSON so quotes in name/email can't break the onclick attribute.
  const gmCtaCtx = JSON.stringify({ to: lead.customer_email, to_name: name, source: 'lead', stated_interest: lead.vehicle_interest || vehicle })
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  const daysOld  = lead.daysInPipeline ?? 0;
  const daysSince = lead.daysSinceActivity ?? daysOld;
  const staleThreshold = stage === 'new' ? 3 : stage === 'contacted' ? 5 : 7;
  const isStale = daysSince >= staleThreshold;

  const phone = lead.customer_phone;
  const email = lead.customer_email;
  const sp    = lead.salesperson;

  // VinSolutions deep link (best effort — adjust URL if your dealer URL differs)
  const vinUrl = lead.vinsolutions_lead_id
    ? `https://coxauto.vinsolutions.com/lead/${lead.vinsolutions_lead_id}`
    : null;

  const urgencyBadge = isStale
    ? `<span class="bg-orange-950/60 border border-orange-700/50 text-orange-400 text-xs px-2 py-0.5 rounded-full font-semibold">⏰ ${daysSince}d no activity</span>`
    : daysSince === 0
    ? `<span class="bg-green-950/60 border border-green-700/50 text-green-400 text-xs px-2 py-0.5 rounded-full font-semibold">Active today</span>`
    : `<span class="text-xs text-gray-600">${daysSince}d ago</span>`;

  return `
  <div class="bg-gray-900 border ${meta.borderColor} rounded-xl p-4 hover:brightness-105 transition group">
    <div class="flex items-start justify-between gap-3 flex-wrap">
      <!-- Left: Customer info -->
      <div class="flex-1 min-w-0">
        <div class="flex items-center gap-2 flex-wrap mb-1.5">
          <span class="${meta.badgeBg} ${meta.textColor} text-xs px-2 py-0.5 rounded-full font-semibold">${meta.icon} ${meta.label}</span>
          ${lead.lead_source ? `<span class="bg-gray-800 text-gray-400 text-xs px-2 py-0.5 rounded-full">${lead.lead_source}</span>` : ''}
          ${urgencyBadge}
        </div>

        <div class="text-base font-bold text-gray-100 truncate">${name}</div>
        <div class="text-sm text-gray-400 mt-0.5 truncate">🚗 ${vehicle}</div>

        <div class="flex flex-wrap items-center gap-3 mt-2 text-xs text-gray-500">
          ${phone ? `<a href="tel:${phone}" class="flex items-center gap-1 hover:text-blue-400 transition">📞 ${phone}</a>` : ''}
          ${email ? `<a href="mailto:${email}" class="flex items-center gap-1 hover:text-blue-400 transition truncate max-w-48">✉ ${email}</a>` : ''}
          ${sp ? `<span class="flex items-center gap-1">👤 ${sp}</span>` : ''}
        </div>
      </div>

      <!-- Right: Actions + age -->
      <div class="flex flex-col items-end gap-2 flex-shrink-0">
        <div class="text-right">
          <div class="text-xs text-gray-600">${daysOld}d in pipeline</div>
          ${lead.last_activity_at
            ? `<div class="text-xs text-gray-600">Last: ${new Date(lead.last_activity_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</div>`
            : `<div class="text-xs text-gray-600">Created: ${new Date(lead.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</div>`}
        </div>
        <div class="flex flex-col gap-1.5 items-end">
          ${lead.customer_email ? `
          <button onclick="draftLeadEmail(${JSON.stringify(lead.id)}, ${JSON.stringify(name)}, ${JSON.stringify(lead.customer_email)}, ${JSON.stringify(vehicle)}, this)"
            class="text-xs px-2.5 py-1.5 bg-mazda-red hover:bg-red-700 text-white rounded-lg transition font-semibold whitespace-nowrap">
            ✍ Draft Email
          </button>
          <button onclick="draftGmCta(${gmCtaCtx}, this)"
            class="text-xs px-2.5 py-1 bg-gray-800 hover:bg-gray-700 text-gray-300 hover:text-white rounded-lg transition border border-gray-700 whitespace-nowrap">
            🎯 GM CTA
          </button>` : `<span class="text-xs text-gray-700 italic">No email on file</span>`}
          ${vinUrl ? `
          <a href="${vinUrl}" target="_blank"
            class="text-xs px-2.5 py-1 bg-gray-800 hover:bg-gray-700 text-gray-400 hover:text-white rounded-lg transition border border-gray-700 whitespace-nowrap">
            Open in CRM ↗
          </a>` : ''}
        </div>
      </div>
    </div>

    ${lead.vin_status && lead.vin_status !== stage ? `
    <div class="mt-2 pt-2 border-t border-gray-800/60 text-xs text-gray-600">
      CRM status: <span class="text-gray-500">${lead.vin_status}</span>
    </div>` : ''}
  </div>`;
}

// ─── Sales Intelligence Panel ─────────────────────────────────────────────────

let salesDataCache   = null;
let activeSalesKey   = null;
let salesChart       = null;
let historyChart     = null;
let historyData      = null;
let activeHistMetric = 'units';

const SHEET_LABELS = {
  upReport:         { label: 'WAG Up Report',           icon: '📋' },
  soldLog:          { label: 'WAG Sold Log',             icon: '🤝' },
  salesReportGross: { label: 'Sales Report — Gross',    icon: '💰' },
  salesReport:      { label: 'Sales Report — Weekly',   icon: '📅' },
  orderForm:        { label: 'Ordering Form Mazda',      icon: '🚗' },
};

async function loadSalesData(forceRefresh = false) {
  if (salesDataCache && !forceRefresh) {
    renderSalesPanel(salesDataCache);
    return;
  }

  // Show loading
  document.getElementById('sales-loading')?.classList.remove('hidden');
  document.getElementById('sales-content')?.classList.add('hidden');
  document.getElementById('sales-metrics')?.classList.add('hidden');
  document.getElementById('sales-auth-prompt')?.classList.add('hidden');
  document.getElementById('sales-tabs').innerHTML = '';

  try {
    const data = await fetch('/api/sheets/wag').then(r => r.json());

    // Check if all sheets failed with auth error
    const allFailed = data.every(s => s.error);
    const isAuthError = allFailed && data.some(s =>
      s.error?.includes('401') || s.error?.includes('403') ||
      s.error?.includes('invalid_grant') || s.error?.includes('unauthorized')
    );

    if (isAuthError) {
      document.getElementById('sales-loading')?.classList.add('hidden');
      document.getElementById('sales-auth-prompt')?.classList.remove('hidden');
      return;
    }

    salesDataCache = data;
    document.getElementById('sales-last-updated').textContent =
      'Updated ' + new Date().toLocaleTimeString();
    renderSalesPanel(data);
    // Load 12-month history in background
    loadHistoryData();
  } catch (err) {
    document.getElementById('sales-loading')?.classList.add('hidden');
    document.getElementById('sales-content').innerHTML =
      `<div class="text-red-400 text-center py-10">Failed to load: ${err.message}</div>`;
    document.getElementById('sales-content')?.classList.remove('hidden');
  }
}

function renderSalesPanel(sheets) {
  document.getElementById('sales-loading')?.classList.add('hidden');

  // Build tab buttons
  const tabsEl = document.getElementById('sales-tabs');
  tabsEl.innerHTML = sheets.map(s => {
    const def = SHEET_LABELS[s.key] ?? { label: s.label, icon: '📄' };
    const hasError = !!s.error;
    const activeKey = activeSalesKey ?? sheets.find(x => !x.error)?.key ?? sheets[0]?.key;
    const isActive = s.key === activeKey;
    return `
    <button onclick="selectSalesSheet('${s.key}')" id="sales-tab-${s.key}"
      class="px-3 py-1.5 rounded-lg text-sm font-medium transition ${isActive
        ? 'bg-mazda-red text-white shadow-lg'
        : 'bg-gray-800 text-gray-400 hover:bg-gray-700 hover:text-white'} ${hasError ? 'opacity-50' : ''}">
      ${def.icon} ${def.label}
      ${hasError
        ? '<span class="ml-1 text-red-300 text-xs" title="' + s.error + '">⚠</span>'
        : `<span class="ml-1 ${isActive ? 'text-red-200' : 'text-gray-600'} text-xs">${s.rowCount ?? 0}</span>`}
    </button>`;
  }).join('');

  // Inventory alert (inject before metrics)
  const alertEl = document.getElementById('sales-inventory-alert');
  if (alertEl) alertEl.innerHTML = renderInventoryAlert(sheets);

  // Render top-level metrics
  renderSalesMetrics(sheets);

  // Show the first non-error sheet (or the previously active one)
  const target = activeSalesKey ?? sheets.find(s => !s.error)?.key ?? sheets[0]?.key;
  if (target) selectSalesSheet(target, sheets);
}

function fmtCurrency(v) {
  if (v == null || v === '') return '—';
  const n = Number(String(v).replace(/[$,]/g, ''));
  if (isNaN(n)) return String(v);
  return '$' + Math.round(n).toLocaleString();
}
function fmtNum(v) {
  if (v == null || v === '') return '—';
  const n = Number(v);
  if (isNaN(n)) return String(v);
  return Math.round(n).toLocaleString();
}
function fmtPct(v) {
  if (v == null || v === '') return '—';
  const n = Number(v);
  if (isNaN(n)) return String(v);
  return n < 1 ? Math.round(n * 100) + '%' : Math.round(n) + '%';
}

function renderInventoryAlert(sheets) {
  const orderForm = sheets.find(s => s.key === 'orderForm');
  const inv = orderForm?.mazdaMetrics;
  if (!inv || orderForm?.error) return '';

  if (!inv.isZeroInventory && inv.totalNeeded === 0) return '';

  const alertClass = inv.isZeroInventory
    ? 'border-red-700 bg-red-950/30'
    : 'border-orange-700 bg-orange-950/20';

  const headline = inv.isZeroInventory
    ? '🚨 Zero Inventory — Mazda Models Unavailable'
    : `⚠️ Low Inventory — ${inv.totalNeeded} Units Needed`;

  const shortfallPills = (inv.shortfalls ?? []).slice(0, 8).map(sf =>
    `<span class="${inv.isZeroInventory ? 'bg-red-950/60 border border-red-800/50 text-red-300' : 'bg-orange-950/50 border border-orange-800/40 text-orange-300'} text-xs px-2.5 py-1 rounded-full font-medium">${sf.model} <span class="font-bold">−${sf.need}</span></span>`
  ).join('');

  const allocationNote = inv.allocationTotal > 0
    ? `<span class="text-yellow-400 text-xs font-medium">✦ ${inv.allocationTotal} units allocated</span>`
    : `<span class="text-gray-600 text-xs">No allocation</span>`;

  return `
  <div class="border ${alertClass} rounded-xl p-4">
    <div class="flex items-center justify-between flex-wrap gap-2 mb-2">
      <div class="text-sm font-bold ${inv.isZeroInventory ? 'text-red-400' : 'text-orange-400'}">${headline}</div>
      ${allocationNote}
    </div>
    ${shortfallPills ? `<div class="flex flex-wrap gap-1.5">${shortfallPills}</div>` : ''}
  </div>`;
}

function renderSalesMetrics(sheets) {
  const metricsEl = document.getElementById('sales-metrics');

  // Pull metrics from the right sheets
  const upReport    = sheets.find(s => s.key === 'upReport');
  const grossReport = sheets.find(s => s.key === 'salesReportGross');
  const weekly      = sheets.find(s => s.key === 'salesReport');
  const orderForm   = sheets.find(s => s.key === 'orderForm');

  const up  = upReport?.mazdaMetrics;
  const gr  = grossReport?.mazdaMetrics?.mazda;
  const wk  = weekly?.mazdaMetrics?.mazda;
  const inv = orderForm?.mazdaMetrics;

  const metrics = [];

  // Units sold / pace (from Up Report)
  if (up?.total?.pace != null) {
    const pace = Math.round(up.total.pace);
    const pyPct = up.total.prevYearPct != null ? fmtPct(up.total.prevYearPct) : null;
    const isGood = up.group?.totalPace ? pace >= (up.group.totalPace ?? pace) * 0.08 : true;
    metrics.push({
      label: 'Units Pace',
      value: pace,
      badge: pyPct ? (Number(up.total.prevYearPct) >= 0 ? `↑ ${pyPct} vs PY` : `↓ ${pyPct} vs PY`) : null,
      badgeColor: up.total.prevYearPct >= 0 ? 'text-green-400' : 'text-red-400',
      color: isGood ? 'text-green-400' : 'text-yellow-400',
      accent: isGood ? 'from-green-600 to-green-800' : 'from-yellow-600 to-yellow-800',
      sub: `New: ${up.new?.pace ?? '—'} · Used: ${up.used?.pace ?? '—'}`,
    });
  }

  // PVR (from gross report — flexible key lookup)
  const pvrKey   = gr ? Object.keys(gr).find(k => /^pvr$/i.test(k.trim())) : null;
  const grossKey = gr ? Object.keys(gr).find(k => /gross.*(pend|total)|total.*gross/i.test(k) || /^gross$/i.test(k.trim())) : null;
  const avgGr    = grossReport?.mazdaMetrics?.groupAvg ?? {};
  const avgPvrKey = Object.keys(avgGr).find(k => /^pvr$/i.test(k.trim()));

  if (gr && pvrKey && gr[pvrKey] != null) {
    const pvr    = Math.round(Number(gr[pvrKey]));
    const avgPvr = Math.round(Number(avgGr[avgPvrKey] ?? 0));
    const isAbove = avgPvr && pvr >= avgPvr;
    metrics.push({
      label: 'Blended PVR',
      value: fmtCurrency(pvr),
      badge: avgPvr ? (isAbove ? `↑ vs $${avgPvr.toLocaleString()} avg` : `↓ vs $${avgPvr.toLocaleString()} avg`) : null,
      badgeColor: isAbove ? 'text-green-400' : 'text-red-400',
      color: isAbove ? 'text-green-400' : 'text-yellow-400',
      accent: isAbove ? 'from-green-600 to-emerald-800' : 'from-yellow-600 to-orange-800',
      sub: `Group avg: ${fmtCurrency(avgPvr)}`,
    });
  }

  // Gross (from gross report)
  const newGrossKey  = gr ? Object.keys(gr).find(k => /new.?gross/i.test(k)) : null;
  const usedGrossKey = gr ? Object.keys(gr).find(k => /used.?gross/i.test(k)) : null;
  if (gr && (grossKey || newGrossKey)) {
    const grossRaw = grossKey ? Number(gr[grossKey])
      : (Number(gr[newGrossKey] ?? 0) + Number(gr[usedGrossKey] ?? 0));
    const gross = Math.round(grossRaw);
    const woKey = gr ? Object.keys(gr).find(k => /gross.*(w\/o|without|no.?pend)/i.test(k)) : null;
    metrics.push({
      label: 'Total Gross',
      value: fmtCurrency(gross),
      badge: null,
      color: 'text-purple-400',
      accent: 'from-purple-700 to-purple-900',
      sub: woKey && gr[woKey] ? `w/o penders: ${fmtCurrency(gr[woKey])}` : 'incl. penders',
    });
  }

  // Closing ratio (from Up Report)
  if (up?.total?.closing != null) {
    const closing = Number(up.total.closing);
    const pct = closing < 1 ? Math.round(closing * 100) : Math.round(closing);
    const color = pct >= 45 ? 'text-green-400' : pct >= 35 ? 'text-yellow-400' : 'text-red-400';
    metrics.push({
      label: 'Closing %',
      value: pct + '%',
      badge: null,
      color,
      accent: pct >= 45 ? 'from-green-600 to-green-900' : pct >= 35 ? 'from-yellow-600 to-yellow-900' : 'from-red-700 to-red-900',
      sub: `New: ${fmtPct(up.new?.closing)} · Used: ${fmtPct(up.used?.closing)}`,
    });
  }

  // Weekly progress (from weekly tracker)
  if (wk?.pctOfObj != null) {
    const pct = Number(wk.pctOfObj);
    const pctDisplay = pct < 1 ? Math.round(pct * 100) : Math.round(pct);
    const color = pctDisplay >= 80 ? 'text-green-400' : pctDisplay >= 50 ? 'text-blue-400' : 'text-yellow-400';
    metrics.push({
      label: 'Monthly Goal',
      value: pctDisplay + '%',
      badge: null,
      color,
      accent: pctDisplay >= 80 ? 'from-green-600 to-green-900' : pctDisplay >= 50 ? 'from-blue-600 to-blue-900' : 'from-yellow-600 to-yellow-900',
      sub: `${wk.total ?? '—'} sold / ${wk.objective ?? '—'} goal`,
      progress: Math.min(pctDisplay, 100),
    });
  }

  // Inventory alert metric
  if (inv) {
    const color = inv.isZeroInventory ? 'text-red-400' : inv.totalNeeded > 0 ? 'text-orange-400' : 'text-green-400';
    metrics.push({
      label: 'Inventory',
      value: inv.isZeroInventory ? 'ZERO' : (inv.totalNeeded > 0 ? `-${inv.totalNeeded}` : '✓ OK'),
      badge: null,
      color,
      accent: inv.isZeroInventory ? 'from-red-700 to-red-900' : inv.totalNeeded > 0 ? 'from-orange-600 to-orange-900' : 'from-green-700 to-green-900',
      sub: inv.totalNeeded > 0 ? `${inv.totalNeeded} needed · ${inv.allocationTotal} alloc` : 'Inventory sufficient',
    });
  }

  if (metrics.length === 0) {
    metricsEl?.classList.add('hidden');
    return;
  }

  metricsEl.className = 'grid gap-3 ' + (metrics.length <= 3 ? 'grid-cols-3' : metrics.length <= 4 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-6');

  metricsEl.innerHTML = metrics.map(m => `
    <div class="bg-gray-900 border border-gray-800 hover:border-gray-700 rounded-xl overflow-hidden transition group">
      <div class="h-1 bg-gradient-to-r ${m.accent ?? 'from-gray-600 to-gray-800'}"></div>
      <div class="p-4 text-center">
        <div class="text-2xl font-bold ${m.color} leading-tight tabular-nums">${m.value}</div>
        ${m.badge ? `<div class="text-xs ${m.badgeColor} mt-0.5 font-medium">${m.badge}</div>` : ''}
        <div class="text-xs text-gray-500 mt-1.5 font-semibold uppercase tracking-wide">${m.label}</div>
        <div class="text-xs text-gray-600 mt-0.5">${m.sub ?? ''}</div>
        ${m.progress != null ? `
        <div class="mt-2 w-full bg-gray-800 rounded-full h-1">
          <div class="h-1 rounded-full bg-gradient-to-r ${m.accent}" style="width:${m.progress}%"></div>
        </div>` : ''}
      </div>
    </div>`).join('');
  metricsEl?.classList.remove('hidden');
}

function selectSalesSheet(key, sheets = null) {
  activeSalesKey = key;
  const data = sheets ?? salesDataCache;
  if (!data) return;

  // Update tab active state
  data.forEach(s => {
    const btn = document.getElementById('sales-tab-' + s.key);
    if (!btn) return;
    btn.className = btn.className
      .replace(/bg-blue-900\s*text-blue-200/g, '')
      .replace(/bg-gray-800\s*text-gray-400/g, '');
    if (s.key === key) {
      btn.classList.add('bg-mazda-red', 'text-white', 'shadow-lg');
      btn.classList.remove('bg-gray-800', 'text-gray-400', 'hover:text-white', 'hover:bg-gray-700');
    } else {
      btn.classList.add('bg-gray-800', 'text-gray-400');
      btn.classList.remove('bg-mazda-red', 'text-white', 'shadow-lg');
    }
  });

  const sheet = data.find(s => s.key === key);
  if (!sheet) return;

  const contentEl = document.getElementById('sales-content');
  contentEl?.classList.remove('hidden');

  const def = SHEET_LABELS[key] ?? { label: sheet.label, icon: '📄' };
  document.getElementById('sales-table-title').textContent = `${def.icon} ${sheet.docTitle || def.label}`;
  document.getElementById('sales-table-count').textContent =
    sheet.error ? ('Error: ' + sheet.error) : `${sheet.rowCount} rows · tab: ${sheet.sheetName}`;

  const bodyEl = document.getElementById('sales-table-body');

  if (sheet.error) {
    bodyEl.innerHTML = `<div class="px-5 py-8 text-center text-red-400 text-sm">${sheet.error}</div>`;
    document.getElementById('sales-chart-area')?.classList.add('hidden');
    return;
  }

  // Complex pivot sheets → show mazdaMetrics card instead of raw table
  const PIVOT_SHEETS = ['upReport', 'salesReportGross', 'salesReport', 'orderForm'];
  if (PIVOT_SHEETS.includes(key)) {
    document.getElementById('sales-chart-area')?.classList.add('hidden');
    if (key === 'salesReportGross') renderGrossChart(sheet);
    bodyEl.innerHTML = renderMazdaMetricCard(sheet);
    return;
  }

  if (sheet.rows.length === 0) {
    bodyEl.innerHTML = `<div class="px-5 py-8 text-center text-gray-600 text-sm">No data in this sheet.</div>`;
    document.getElementById('sales-chart-area')?.classList.add('hidden');
    return;
  }

  document.getElementById('sales-chart-area')?.classList.add('hidden');

  // Standard row/column table (Sold Log)
  const headers = sheet.headers.filter(h => h !== '');
  const rows = sheet.rows;

  bodyEl.innerHTML = `
  <table class="w-full text-xs text-left border-collapse">
    <thead class="sticky top-0 bg-gray-800 z-10">
      <tr>
        ${headers.map(h => `<th class="px-3 py-2.5 text-gray-400 font-semibold whitespace-nowrap border-b border-gray-700 uppercase tracking-wide text-xs">${h}</th>`).join('')}
      </tr>
    </thead>
    <tbody>
      ${rows.map((row, i) => `
        <tr class="${i % 2 === 0 ? 'bg-gray-900' : 'bg-gray-800/30'} hover:bg-blue-950/20 transition border-b border-gray-800/40">
          ${headers.map(h => {
            const v = row[h];
            const raw = v != null && v !== '' ? String(v) : null;
            const isMoney = raw && /^\$?[\d,]+(\.\d+)?$/.test(raw.replace(/[$,]/g,'')) && /gross|pvr|price|front|back|total/i.test(h);
            const display = raw
              ? (isMoney ? fmtCurrency(raw) : raw)
              : '<span class="text-gray-700">—</span>';
            return `<td class="px-3 py-2 text-gray-300 whitespace-nowrap max-w-xs truncate">${display}</td>`;
          }).join('')}
        </tr>`).join('')}
    </tbody>
  </table>`;
}

// ─── Mazda Metric Cards (replaces gibberish raw tables) ───────────────────────

function renderMazdaMetricCard(sheet) {
  const m = sheet.mazdaMetrics;
  const driveUrl = `https://docs.google.com/spreadsheets/d/${sheet.id}/edit`;
  const openLink = `<a href="${driveUrl}" target="_blank" class="text-xs text-blue-400 hover:text-blue-300 underline">↗ Open in Drive</a>`;

  if (!m || m.extractionError) {
    return `<div class="px-5 py-8 text-center space-y-3">
      <div class="text-gray-500 text-sm">Complex sheet structure — data extraction in progress.</div>
      ${openLink}
    </div>`;
  }

  // UP REPORT card
  if (sheet.key === 'upReport') {
    const secRow = (label, sec, accentBg, accentText) => {
      const sold    = m[sec]?.sold ?? '—';
      const pace    = m[sec]?.pace != null ? Math.round(m[sec].pace) : '—';
      const closing = fmtPct(m[sec]?.closing);
      const ups     = m[sec]?.ups ?? '—';
      const py      = m[sec]?.prevYear ?? '—';
      const pyPct   = m[sec]?.prevYearPct != null ? fmtPct(m[sec].prevYearPct) : null;
      const paceColor = m[sec]?.pace > 0 ? 'text-green-400' : 'text-red-400';
      return `
      <tr class="border-b border-gray-800/60 hover:bg-gray-800/30 transition">
        <td class="py-2.5 pl-4 pr-3 whitespace-nowrap">
          <span class="inline-flex items-center gap-1.5 text-xs font-semibold ${accentText} uppercase tracking-wide">${label}</span>
        </td>
        <td class="py-2.5 px-3 text-sm text-gray-200 text-right tabular-nums">${ups}</td>
        <td class="py-2.5 px-3 text-sm font-bold text-gray-100 text-right tabular-nums">${sold}</td>
        <td class="py-2.5 px-3 text-sm text-gray-300 text-right tabular-nums">${closing}</td>
        <td class="py-2.5 px-3 text-sm font-bold ${paceColor} text-right tabular-nums">${pace}</td>
        <td class="py-2.5 px-3 text-right">
          <span class="text-xs text-gray-500">${py}</span>
          ${pyPct ? `<span class="ml-1 text-xs ${Number(m[sec]?.prevYearPct) >= 0 ? 'text-green-500' : 'text-red-500'}">${Number(m[sec]?.prevYearPct) >= 0 ? '↑' : '↓'}${pyPct}</span>` : ''}
        </td>
      </tr>`;
    };

    const daysLeft = (m.sellingDays && m.daysPassed) ? (m.sellingDays - m.daysPassed) : null;

    return `<div class="p-5 space-y-5">
      <!-- Header -->
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2">
          <div class="w-1 h-5 bg-mazda-red rounded-full"></div>
          <div class="text-sm font-bold text-gray-100">Wallace Mazda — Traffic & Sales</div>
        </div>
        ${openLink}
      </div>

      <!-- Traffic stat pills -->
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
        ${[
          { label: 'Internet Ups', value: m.internetUps, color: 'text-blue-400', bg: 'bg-blue-950/40 border-blue-800/50', icon: '🌐' },
          { label: 'Phone Ups',    value: m.phoneUps,    color: 'text-purple-400', bg: 'bg-purple-950/40 border-purple-800/50', icon: '📞' },
          { label: 'Selling Days', value: m.sellingDays, color: 'text-gray-200', bg: 'bg-gray-800/60 border-gray-700/50', icon: '📅' },
          { label: 'Days Left',    value: daysLeft ?? m.daysPassed, color: daysLeft != null && daysLeft <= 5 ? 'text-orange-400' : 'text-gray-200', bg: 'bg-gray-800/60 border-gray-700/50', icon: daysLeft != null && daysLeft <= 5 ? '⏰' : '📆', sublabel: daysLeft != null ? 'days left' : 'days in' },
        ].map(s => `
          <div class="border ${s.bg} rounded-xl p-3 text-center">
            <div class="text-lg mb-0.5">${s.icon}</div>
            <div class="text-2xl font-bold ${s.color} tabular-nums leading-tight">${s.value ?? '—'}</div>
            <div class="text-xs text-gray-500 mt-1">${s.sublabel ?? s.label}</div>
          </div>`).join('')}
      </div>

      <!-- New / Used / Total table -->
      <div class="bg-gray-950/50 rounded-xl border border-gray-800 overflow-hidden">
        <table class="w-full text-left">
          <thead>
            <tr class="bg-gray-800/60">
              <th class="py-2 pl-4 pr-3 text-xs text-gray-500 font-semibold uppercase tracking-wide w-24"></th>
              <th class="py-2 px-3 text-xs text-gray-500 font-semibold text-right uppercase tracking-wide">Ups</th>
              <th class="py-2 px-3 text-xs text-gray-400 font-semibold text-right uppercase tracking-wide">Sold</th>
              <th class="py-2 px-3 text-xs text-gray-500 font-semibold text-right uppercase tracking-wide">Close%</th>
              <th class="py-2 px-3 text-xs text-gray-400 font-semibold text-right uppercase tracking-wide">Pace</th>
              <th class="py-2 px-3 text-xs text-gray-500 font-semibold text-right uppercase tracking-wide">vs PY</th>
            </tr>
          </thead>
          <tbody>
            ${secRow('New', 'new', 'bg-green-950/20', 'text-green-400')}
            ${secRow('Used', 'used', 'bg-blue-950/20', 'text-blue-400')}
            <tr class="border-b border-gray-700 hover:bg-gray-800/30 transition bg-gray-800/20">
              <td class="py-2.5 pl-4 pr-3 whitespace-nowrap">
                <span class="inline-flex items-center gap-1.5 text-xs font-bold text-white uppercase tracking-wide">Total</span>
              </td>
              <td class="py-2.5 px-3 text-sm font-bold text-white text-right tabular-nums">${m.total?.ups ?? '—'}</td>
              <td class="py-2.5 px-3 text-sm font-bold text-white text-right tabular-nums">${m.total?.sold ?? '—'}</td>
              <td class="py-2.5 px-3 text-sm text-gray-200 text-right tabular-nums">${fmtPct(m.total?.closing)}</td>
              <td class="py-2.5 px-3 text-sm font-bold ${m.total?.pace > 0 ? 'text-green-400' : 'text-red-400'} text-right tabular-nums">${m.total?.pace != null ? Math.round(m.total.pace) : '—'}</td>
              <td class="py-2.5 px-3 text-right">
                <span class="text-xs text-gray-500">${m.total?.prevYear ?? '—'}</span>
                ${m.total?.prevYearPct != null ? `<span class="ml-1 text-xs ${Number(m.total.prevYearPct) >= 0 ? 'text-green-500' : 'text-red-500'}">${Number(m.total.prevYearPct) >= 0 ? '↑' : '↓'}${fmtPct(m.total.prevYearPct)}</span>` : ''}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      ${m.group?.totalSold != null ? `
      <div class="flex items-center gap-4 text-xs text-gray-600 pt-1 border-t border-gray-800">
        <span>Group total: <span class="text-gray-400 font-semibold">${m.group.totalSold}</span></span>
        ${m.total?.sold != null && m.group.totalSold ? `<span>Mazda share: <span class="text-gray-400 font-semibold">${Math.round(m.total.sold / m.group.totalSold * 100)}%</span></span>` : ''}
        ${m.group?.totalPace != null ? `<span>Group pace: <span class="text-gray-400 font-semibold">${Math.round(m.group.totalPace)}</span></span>` : ''}
      </div>` : ''}
    </div>`;
  }

  // SALES REPORT GROSS card
  if (sheet.key === 'salesReportGross') {
    const mazda = m.mazda ?? {};
    const avg   = m.groupAvg ?? {};
    const cols  = Object.keys(mazda).filter(k => mazda[k] != null);
    const isPct = (k) => /%|pct|pender/i.test(k);
    const isAmt = (k) => /gross|pvr/i.test(k);

    // Identify key metrics for hero treatment
    const pvrK   = cols.find(k => /^pvr$/i.test(k.trim()));
    const grK    = cols.find(k => /gross.*(pend|total)|total.*gross/i.test(k) || /^gross$/i.test(k.trim()));
    const heroKeys = [pvrK, grK].filter(Boolean);
    const restCols = cols.filter(k => !heroKeys.includes(k));

    const metricCard = (k, large = false) => {
      const v = mazda[k];
      const a = avg[k];
      const display    = isAmt(k) ? fmtCurrency(v) : isPct(k) ? fmtPct(v) : fmtNum(v);
      const avgDisplay = a != null ? (isAmt(k) ? fmtCurrency(a) : isPct(k) ? fmtPct(a) : fmtNum(a)) : null;
      const numV = Number(String(v ?? '').replace(/[$,%]/g, ''));
      const numA = a != null ? Number(String(a).replace(/[$,%]/g, '')) : null;
      const isAbove = numA != null && !isNaN(numV) && !isNaN(numA) && numV >= numA;
      const compColor = numA != null ? (isAbove ? 'text-green-400' : 'text-red-400') : 'text-gray-100';
      const arrow = numA != null ? (isAbove ? '▲' : '▼') : '';
      return `<div class="bg-gray-800/70 border border-gray-700/50 rounded-xl p-${large ? '4' : '3'} hover:border-gray-600 transition">
        <div class="text-xs text-gray-500 uppercase tracking-wide font-semibold mb-1.5">${k}</div>
        <div class="${large ? 'text-2xl' : 'text-lg'} font-bold ${compColor} tabular-nums leading-tight">${display}</div>
        ${numA != null ? `
        <div class="flex items-center gap-1 mt-1">
          <span class="text-xs ${isAbove ? 'text-green-500' : 'text-red-500'}">${arrow}</span>
          <span class="text-xs text-gray-600">Group: ${avgDisplay}</span>
        </div>` : ''}
      </div>`;
    };

    return `<div class="p-5 space-y-4">
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2">
          <div class="w-1 h-5 bg-mazda-red rounded-full"></div>
          <div class="text-sm font-bold text-gray-100">Wallace Mazda — Gross Summary</div>
        </div>
        ${openLink}
      </div>
      ${heroKeys.length > 0 ? `
      <div class="grid grid-cols-${heroKeys.length} gap-3">
        ${heroKeys.map(k => metricCard(k, true)).join('')}
      </div>` : ''}
      ${restCols.length > 0 ? `
      <div class="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
        ${restCols.map(k => metricCard(k, false)).join('')}
      </div>` : ''}
    </div>`;
  }

  // WEEKLY TRACKER card
  if (sheet.key === 'salesReport') {
    const mazda = m.mazda ?? {};
    const group = m.groupTotal ?? {};
    const rawPct = mazda.pctOfObj != null ? Number(mazda.pctOfObj) : null;
    const pct = rawPct != null ? (rawPct < 1 ? Math.round(rawPct * 100) : Math.round(rawPct)) : null;
    const barColor = pct == null ? 'bg-gray-600'
      : pct >= 100 ? 'bg-green-400'
      : pct >= 75 ? 'bg-green-500'
      : pct >= 50 ? 'bg-blue-500'
      : pct >= 25 ? 'bg-yellow-500' : 'bg-red-500';
    const pctColor = pct == null ? 'text-gray-400'
      : pct >= 75 ? 'text-green-400' : pct >= 50 ? 'text-blue-400' : 'text-yellow-400';
    const mazdaShare = mazda.total != null && group.total ? Math.round(mazda.total / group.total * 100) : null;

    return `<div class="p-5 space-y-5">
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2">
          <div class="w-1 h-5 bg-mazda-red rounded-full"></div>
          <div class="text-sm font-bold text-gray-100">Wallace Mazda — Monthly Tracker</div>
        </div>
        ${openLink}
      </div>

      <!-- Big scoreboard -->
      <div class="grid grid-cols-2 gap-3">
        <div class="bg-gray-800/70 border border-gray-700/50 rounded-xl p-4 text-center">
          <div class="text-xs text-gray-500 uppercase tracking-wide font-semibold mb-2">Sold This Month</div>
          <div class="text-4xl font-bold text-white tabular-nums">${mazda.total ?? '—'}</div>
          <div class="flex justify-center gap-3 mt-3">
            <span class="bg-green-950/60 text-green-400 text-xs px-2.5 py-1 rounded-full font-semibold">🆕 New: ${mazda.new ?? '—'}</span>
            <span class="bg-blue-950/60 text-blue-400 text-xs px-2.5 py-1 rounded-full font-semibold">🔄 Used: ${mazda.used ?? '—'}</span>
          </div>
        </div>
        <div class="bg-gray-800/70 border border-gray-700/50 rounded-xl p-4 text-center">
          <div class="text-xs text-gray-500 uppercase tracking-wide font-semibold mb-2">Monthly Goal</div>
          <div class="text-4xl font-bold text-yellow-400 tabular-nums">${mazda.objective ?? '—'}</div>
          ${pct != null ? `
          <div class="mt-3">
            <span class="text-sm font-bold ${pctColor}">${pct}% complete</span>
          </div>` : ''}
        </div>
      </div>

      <!-- Progress bar -->
      ${pct != null ? `
      <div class="space-y-2">
        <div class="flex justify-between items-center text-xs">
          <span class="text-gray-500 font-medium">Monthly Objective Progress</span>
          <span class="${pctColor} font-bold text-sm">${pct}%</span>
        </div>
        <div class="w-full bg-gray-800 rounded-full h-4 overflow-hidden">
          <div class="h-4 rounded-full ${barColor} transition-all relative" style="width:${Math.min(pct,100)}%">
            ${pct >= 15 ? `<span class="absolute inset-0 flex items-center justify-center text-xs font-bold text-white/80">${mazda.total} / ${mazda.objective}</span>` : ''}
          </div>
        </div>
        <div class="flex justify-between text-xs text-gray-600">
          <span>0</span>
          <span class="text-gray-500">${Math.round((mazda.objective ?? 0) * 0.5)} (50%)</span>
          <span>${mazda.objective ?? '—'}</span>
        </div>
      </div>` : ''}

      ${group.total != null ? `
      <div class="flex items-center gap-4 pt-1 border-t border-gray-800 text-xs text-gray-600">
        <span>Group total: <span class="text-gray-400 font-semibold">${group.total}</span></span>
        ${mazdaShare != null ? `<span>Mazda share: <span class="text-gray-400 font-semibold">${mazdaShare}%</span></span>` : ''}
      </div>` : ''}
    </div>`;
  }

  // ORDER FORM card
  if (sheet.key === 'orderForm') {
    const inv = m;
    const coverage = inv.allocationTotal > 0 && inv.totalNeeded > 0
      ? Math.min(Math.round(inv.allocationTotal / inv.totalNeeded * 100), 100) : 0;

    return `<div class="p-5 space-y-5">
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2">
          <div class="w-1 h-5 bg-mazda-red rounded-full"></div>
          <div class="text-sm font-bold text-gray-100">Mazda Inventory & Ordering</div>
        </div>
        ${openLink}
      </div>

      ${inv.isZeroInventory ? `
      <div class="bg-red-950/50 border border-red-700 rounded-xl px-4 py-3 flex items-center gap-3">
        <span class="text-2xl">🚨</span>
        <div>
          <div class="text-sm font-bold text-red-400">Zero Inventory — All Models Unavailable</div>
          <div class="text-xs text-red-500/70 mt-0.5">Immediate ordering action required</div>
        </div>
      </div>` : ''}

      <!-- Summary stats -->
      <div class="grid grid-cols-3 gap-3 text-center">
        <div class="bg-red-950/30 border border-red-800/40 rounded-xl p-3">
          <div class="text-2xl font-bold text-red-400 tabular-nums">${inv.totalNeeded}</div>
          <div class="text-xs text-gray-500 mt-1">Units Needed</div>
        </div>
        <div class="bg-yellow-950/30 border border-yellow-800/40 rounded-xl p-3">
          <div class="text-2xl font-bold text-yellow-400 tabular-nums">${inv.allocationTotal}</div>
          <div class="text-xs text-gray-500 mt-1">Allocation</div>
        </div>
        <div class="bg-gray-800/50 border border-gray-700/50 rounded-xl p-3">
          <div class="text-2xl font-bold ${coverage >= 100 ? 'text-green-400' : coverage >= 50 ? 'text-yellow-400' : 'text-red-400'} tabular-nums">${coverage}%</div>
          <div class="text-xs text-gray-500 mt-1">Coverage</div>
        </div>
      </div>

      ${inv.allocationTotal > 0 ? `
      <div class="space-y-1.5">
        <div class="flex justify-between text-xs"><span class="text-gray-500">Allocation coverage</span><span class="${coverage >= 100 ? 'text-green-400' : 'text-yellow-400'} font-bold">${coverage}%</span></div>
        <div class="w-full bg-gray-800 rounded-full h-2 overflow-hidden">
          <div class="h-2 rounded-full ${coverage >= 100 ? 'bg-green-500' : 'bg-yellow-500'}" style="width:${coverage}%"></div>
        </div>
      </div>` : ''}

      <!-- Per-model shortfall grid -->
      ${(inv.shortfalls ?? []).length > 0 ? `
      <div>
        <div class="text-xs text-gray-500 uppercase tracking-wide font-semibold mb-2.5">Units to Order by Model</div>
        <div class="grid grid-cols-3 sm:grid-cols-5 gap-2">
          ${(inv.shortfalls ?? []).map(sf => {
            const urgency = sf.need >= 5 ? 'bg-red-950/50 border-red-700/60 text-red-400' : 'bg-orange-950/30 border-orange-700/40 text-orange-400';
            return `<div class="border ${urgency} rounded-xl p-2.5 text-center hover:brightness-110 transition">
              <div class="text-lg font-bold tabular-nums">−${sf.need}</div>
              <div class="text-xs text-gray-400 mt-0.5 font-medium">${sf.model}</div>
            </div>`;
          }).join('')}
        </div>
      </div>` : `<div class="text-center text-gray-600 text-sm py-2">No shortfalls detected</div>`}
    </div>`;
  }

  return `<div class="px-5 py-8 text-center text-gray-600 text-sm">Metrics extracted — no card template for ${sheet.key}. ${openLink}</div>`;
}

// ─── 12-Month History Chart ───────────────────────────────────────────────────

async function loadHistoryData() {
  try {
    const data = await fetch('/api/sheets/wag/history').then(r => r.json());
    if (Array.isArray(data) && data.length > 0) {
      historyData = data;
      renderHistoryChart(data, activeHistMetric);
    } else {
      document.getElementById('history-loading').textContent = 'No historical data found in Drive.';
    }
  } catch (err) {
    document.getElementById('history-loading').textContent = 'Could not load history: ' + err.message;
  }
}

function setHistoryMetric(metric) {
  activeHistMetric = metric;
  ['units', 'pvr', 'gross'].forEach(m => {
    const btn = document.getElementById('hm-' + m);
    if (!btn) return;
    if (m === metric) {
      btn.className = 'text-xs px-3 py-1 rounded-md font-semibold bg-mazda-red text-white shadow';
    } else {
      btn.className = 'text-xs px-3 py-1 rounded-md bg-gray-800 text-gray-400 hover:bg-gray-700 hover:text-white transition';
    }
  });
  if (historyData) renderHistoryChart(historyData, metric);
}

function renderHistoryChart(data, metric) {
  const loadingEl = document.getElementById('history-loading');
  const canvas    = document.getElementById('history-chart');
  if (!canvas) return;

  const METRICS = {
    units: { key: 'unitsSold', label: 'Units Sold',   color: 'rgba(59,130,246,0.7)',  border: '#3b82f6', fmt: v => v },
    pvr:   { key: 'pvr',       label: 'PVR ($)',       color: 'rgba(34,197,94,0.7)',   border: '#22c55e', fmt: v => '$' + v.toLocaleString() },
    gross: { key: 'gross',     label: 'Gross ($)',     color: 'rgba(168,85,247,0.7)', border: '#a855f7', fmt: v => '$' + Math.round(v/1000) + 'K' },
  };

  const def    = METRICS[metric] ?? METRICS.units;
  const labels = data.map(d => d.period?.label ?? d.key);
  const values = data.map(d => d[def.key] ?? 0);

  if (values.every(v => v === 0)) {
    loadingEl.textContent = `No ${def.label} data found across monthly files yet.`;
    canvas.classList.add('hidden');
    loadingEl.classList.remove('hidden');
    return;
  }

  loadingEl.classList.add('hidden');
  canvas.classList.remove('hidden');

  if (historyChart) { historyChart.destroy(); historyChart = null; }

  historyChart = new Chart(canvas, {
    type: 'bar',
    data: {
      labels,
      datasets: [{
        label: def.label,
        data: values,
        backgroundColor: labels.map((l, i) => i === labels.length - 1 ? 'rgba(192,39,45,0.8)' : def.color),
        borderColor:     labels.map((l, i) => i === labels.length - 1 ? '#C0272D' : def.border),
        borderWidth: 0,
        borderRadius: 6,
        borderSkipped: false,
      }],
    },
    options: {
      responsive: true,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#1f2937',
          borderColor: '#374151',
          borderWidth: 1,
          titleColor: '#9ca3af',
          bodyColor: '#f3f4f6',
          padding: 10,
          callbacks: { label: ctx => ` ${def.fmt(ctx.parsed.y)}` },
        },
      },
      scales: {
        x: { ticks: { color: '#6b7280', font: { size: 10 } }, grid: { display: false }, border: { display: false } },
        y: { ticks: { color: '#6b7280', font: { size: 10 }, callback: v => def.fmt(v) }, grid: { color: '#1f2937' }, border: { display: false }, beginAtZero: true },
      },
    },
  });
}

function renderGrossChart(sheet) {
  const chartArea = document.getElementById('sales-chart-area');
  const canvas    = document.getElementById('sales-chart');

  // Find dealer name column (col 0) and PVR column
  const pvrCol = sheet.headers.findIndex(h => /^pvr$/i.test(h.trim()));
  if (pvrCol === -1) { chartArea?.classList.add('hidden'); return; }

  // Filter out empty rows and the AVG row
  const dataRows = sheet.rows.filter(r => {
    const dealer = String(r[sheet.headers[0]] ?? '').trim();
    return dealer && !/avg|average|total/i.test(dealer);
  });

  if (dataRows.length === 0) { chartArea?.classList.add('hidden'); return; }

  chartArea?.classList.remove('hidden');
  document.querySelector('#sales-chart-area .text-gray-500').textContent =
    'Dealer PVR Comparison — WAG Sales Report';

  const labels = dataRows.map(r => String(r[sheet.headers[0]] ?? '').trim());
  const values = dataRows.map(r => Number(r[sheet.headers[pvrCol]] ?? 0));
  const colors = labels.map(l => /mazda/i.test(l) ? 'rgba(192,39,45,0.85)' : 'rgba(59,130,246,0.5)');
  const borders = labels.map(l => /mazda/i.test(l) ? '#C0272D' : 'rgba(59,130,246,0.8)');

  if (salesChart) { salesChart.destroy(); salesChart = null; }

  salesChart = new Chart(canvas, {
    type: 'bar',
    data: {
      labels,
      datasets: [{
        label: 'PVR',
        data: values,
        backgroundColor: colors,
        borderColor: borders,
        borderWidth: 1,
        borderRadius: 4,
      }],
    },
    options: {
      responsive: true,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#1f2937',
          borderColor: '#374151',
          borderWidth: 1,
          titleColor: '#9ca3af',
          bodyColor: '#f3f4f6',
          padding: 10,
          callbacks: { label: ctx => ` $${Math.round(ctx.parsed.y).toLocaleString()} PVR` },
        },
      },
      scales: {
        x: { ticks: { color: '#6b7280', font: { size: 10 } }, grid: { display: false }, border: { display: false } },
        y: { ticks: { color: '#6b7280', font: { size: 10 }, callback: v => '$' + Math.round(v).toLocaleString() }, grid: { color: '#1f2937' }, border: { display: false }, beginAtZero: false },
      },
    },
  });
}

// ─── Equity & Incentives View ─────────────────────────────────────────────────

let equityCache       = null;   // { prospects, stats, worklist, segmentMeta }
let equityTierFilter  = null;   // null = all tiers
let equityQuickFilter = null;   // 'expiring' | 'due' | 'stalled' | 'orphans' | null

const EQUITY_TIER_META = {
  NOW:     { label: 'NOW',     icon: '🔴', textColor: 'text-red-400',    borderColor: 'border-red-700/60',    badgeBg: 'bg-red-900/60' },
  HOT:     { label: 'HOT',     icon: '🟠', textColor: 'text-orange-400', borderColor: 'border-orange-700/60', badgeBg: 'bg-orange-900/50' },
  WARM:    { label: 'WARM',    icon: '🟡', textColor: 'text-yellow-400', borderColor: 'border-yellow-700/60', badgeBg: 'bg-yellow-900/50' },
  NURTURE: { label: 'NURTURE', icon: '⚪', textColor: 'text-gray-400',   borderColor: 'border-gray-700/50',   badgeBg: 'bg-gray-700/60' },
};

const eMoney = (n) => n != null && n !== '' ? '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 }) : '';
const eVeh   = (y, mk, md) => [y, mk, md].filter(Boolean).join(' ');

async function loadEquityData(forceRefresh = false) {
  if (equityCache && !forceRefresh) { renderEquity(); return; }

  document.getElementById('equity-loading')?.classList.remove('hidden');
  document.getElementById('equity-list')?.classList.add('hidden');
  document.getElementById('equity-empty')?.classList.add('hidden');

  try {
    const [listRes, statsRes, worklistRes] = await Promise.all([
      fetch('/api/equity').then(r => r.json()),
      fetch('/api/equity/stats').then(r => r.json()),
      fetch('/api/equity/worklist').then(r => r.json()),
    ]);
    equityCache = {
      prospects:   listRes.prospects ?? [],
      segmentMeta: listRes.segmentMeta ?? {},
      stats:       statsRes,
      worklist:    worklistRes,
    };
    document.getElementById('equity-last-updated').textContent = 'Updated ' + new Date().toLocaleTimeString();
    renderEquity();
  } catch (err) {
    document.getElementById('equity-loading').innerHTML =
      `<div class="text-red-400 text-sm">Failed to load equity data: ${err.message}</div>`;
  }
}

function renderEquity() {
  document.getElementById('equity-loading')?.classList.add('hidden');
  const { stats, worklist, segmentMeta } = equityCache;

  // Worklist hero
  const w = document.getElementById('equity-worklist');
  const exp = worklist?.expiringSoon ?? { count: 0, dollars: 0 };
  const hero = [
    { key: 'expiring', icon: '⏳', big: exp.count, sub: `expiring ≤8d · ${eMoney(exp.dollars)}`,  color: 'text-red-400',    border: 'border-red-700/60' },
    { key: 'orphans',  icon: '👤', big: stats?.orphans ?? 0, sub: 'unassigned (claim!)',           color: 'text-orange-400', border: 'border-orange-700/60' },
    { key: 'due',      icon: '📲', big: stats?.dueNow ?? 0,  sub: 'touches due now',                color: 'text-blue-400',   border: 'border-blue-700/60' },
    { key: 'stalled',  icon: '⚠️', big: stats?.stalled ?? 0, sub: 'stalled (4d+ no touch)',         color: 'text-yellow-400', border: 'border-yellow-700/60' },
  ];
  w.innerHTML = hero.map(h => `
    <button onclick="setEquityQuick('${h.key}')" id="equity-hero-${h.key}"
      class="bg-gray-900 border ${h.border} hover:brightness-110 rounded-xl p-3 text-center transition cursor-pointer">
      <div class="text-xl">${h.icon}</div>
      <div class="text-2xl font-bold ${h.color} tabular-nums">${h.big}</div>
      <div class="text-xs text-gray-500 mt-0.5">${h.sub}</div>
    </button>`).join('');

  // Tier filter buttons
  const tf = document.getElementById('equity-tier-filters');
  tf.innerHTML = ['NOW', 'HOT', 'WARM', 'NURTURE'].map(t => {
    const m = EQUITY_TIER_META[t];
    const count = stats?.byTier?.[t] ?? 0;
    const active = equityTierFilter === t;
    return `<button onclick="setEquityTier('${t}')"
      class="text-xs px-2.5 py-1 rounded-lg font-semibold transition border ${active ? `${m.badgeBg} ${m.textColor} border-current` : 'bg-gray-800 text-gray-400 border-gray-700 hover:text-white'}">
      ${m.icon} ${m.label} <span class="ml-1 opacity-70">${count}</span></button>`;
  }).join('');

  // Segment dropdown
  const seg = document.getElementById('equity-segment-filter');
  const cur = seg.value;
  const segs = Object.entries(stats?.bySegment ?? {}).sort((a, b) => b[1] - a[1]);
  seg.innerHTML = '<option value="">All segments</option>' + segs.map(([k, v]) => {
    const m = (segmentMeta ?? {})[k];
    return `<option value="${k}" ${k === cur ? 'selected' : ''}>${m ? m.icon + ' ' + m.label : k} (${v})</option>`;
  }).join('');

  filterEquity();
}

function setEquityTier(t) {
  equityTierFilter = equityTierFilter === t ? null : t;
  equityQuickFilter = null;
  renderEquity();
}

function setEquityQuick(key) {
  equityQuickFilter = equityQuickFilter === key ? null : key;
  equityTierFilter = null;
  // reflect orphan quick-filter in the checkbox
  const orphanBox = document.getElementById('equity-orphan-only');
  if (orphanBox) orphanBox.checked = equityQuickFilter === 'orphans';
  ['expiring', 'orphans', 'due', 'stalled'].forEach(k => {
    document.getElementById('equity-hero-' + k)?.classList.toggle('ring-2', equityQuickFilter === k);
    document.getElementById('equity-hero-' + k)?.classList.toggle('ring-mazda-red', equityQuickFilter === k);
  });
  filterEquity();
}

function filterEquity() {
  if (!equityCache) return;
  const search   = (document.getElementById('equity-search')?.value ?? '').trim().toLowerCase();
  const segment  = document.getElementById('equity-segment-filter')?.value ?? '';
  const orphanly = document.getElementById('equity-orphan-only')?.checked;

  let rows = equityCache.prospects.slice();
  if (equityTierFilter) rows = rows.filter(p => p.priority_tier === equityTierFilter);
  if (segment)          rows = rows.filter(p => p.segment === segment);
  if (orphanly)         rows = rows.filter(p => p.is_orphan);
  if (equityQuickFilter === 'expiring') rows = rows.filter(p => p.days_to_expiration != null && p.days_to_expiration >= 0 && p.days_to_expiration <= 8);
  if (equityQuickFilter === 'due')      rows = rows.filter(p => p.is_due);
  if (equityQuickFilter === 'stalled')  rows = rows.filter(p => p.is_stalled);
  if (equityQuickFilter === 'orphans')  rows = rows.filter(p => p.is_orphan);
  if (search) rows = rows.filter(p =>
    (p.full_name ?? '').toLowerCase().includes(search) ||
    (p.target_model ?? '').toLowerCase().includes(search) ||
    (p.current_model ?? '').toLowerCase().includes(search) ||
    (p.email ?? '').toLowerCase().includes(search) ||
    (p.redemption_code ?? '').toLowerCase().includes(search));

  const listEl  = document.getElementById('equity-list');
  const emptyEl = document.getElementById('equity-empty');
  if (rows.length === 0) {
    listEl?.classList.add('hidden');
    emptyEl?.classList.remove('hidden');
    const msg = document.querySelector('#equity-empty .text-sm');
    if (msg) msg.textContent = equityCache.prospects.length === 0
      ? 'No prospects yet. Import a Mastermind loyalty or private-incentive CSV to begin.'
      : 'No prospects match your filters.';
    return;
  }
  emptyEl?.classList.add('hidden');
  listEl?.classList.remove('hidden');
  const total = equityCache.prospects.length;
  const countLine = rows.length !== total ? `<div class="text-xs text-gray-500 mb-1">${rows.length} of ${total} prospects</div>` : '';
  listEl.innerHTML = countLine + rows.map(renderProspectCard).join('');
}

function renderProspectCard(p) {
  const tier = EQUITY_TIER_META[p.priority_tier] ?? EQUITY_TIER_META.NURTURE;
  const name = p.full_name || 'Unknown';
  const current = eVeh(p.current_year, p.current_make, p.current_model) || '—';
  const target  = eVeh(p.target_year, p.target_make, p.target_model) || 'new Mazda';
  const segMeta = p.segment_meta;

  // Incentive / expiration
  const dExp = p.days_to_expiration;
  const incBadge = p.incentive_amount ? `
    <span class="text-xs px-2 py-0.5 rounded-full font-semibold ${dExp != null && dExp <= 8 ? 'bg-red-900/60 text-red-300' : 'bg-green-900/40 text-green-300'}">
      ${eMoney(p.incentive_amount)}${p.incentive_expiration ? ` · exp ${new Date(p.incentive_expiration).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}${dExp != null ? (dExp < 0 ? ' (expired)' : dExp === 0 ? ' (today!)' : ` (${dExp}d)`) : ''}` : ''}
    </span>` : '';

  const deltaBadge = (p.payment_delta != null && p.payment_delta < 0)
    ? `<span class="bg-emerald-900/40 text-emerald-300 text-xs px-2 py-0.5 rounded-full font-semibold">📉 ${eMoney(Math.abs(p.payment_delta))}/mo lower</span>` : '';
  const bpsBadge = p.bps != null ? `<span class="bg-purple-900/40 text-purple-300 text-xs px-2 py-0.5 rounded-full font-semibold">BPS ${p.bps}</span>` : '';
  const orphanBadge = p.is_orphan ? `<span class="bg-orange-950/60 border border-orange-700/50 text-orange-400 text-xs px-2 py-0.5 rounded-full font-semibold">👤 Orphan</span>` : (p.assigned_to ? `<span class="text-xs text-gray-500">👤 ${p.assigned_to}</span>` : '');
  const spanishBadge = p.spanish_candidate ? `<span class="bg-blue-900/40 text-blue-300 text-xs px-2 py-0.5 rounded-full">🗣️ ES</span>` : '';
  const stalledBadge = p.is_stalled ? `<span class="bg-yellow-950/60 border border-yellow-700/50 text-yellow-400 text-xs px-2 py-0.5 rounded-full font-semibold">⚠️ stalled</span>` : (p.is_due ? `<span class="bg-blue-950/60 border border-blue-700/50 text-blue-300 text-xs px-2 py-0.5 rounded-full font-semibold">📲 due</span>` : '');

  const phone = p.phone_mobile || p.phone_home;
  const j = (v) => JSON.stringify(v ?? '');

  // text button compliance
  const textReasonMap = { no_consent: 'Needs SMS consent', no_mobile: 'No mobile', quiet_hours: 'Quiet hours (8a–9p)', do_not_contact: 'Do not contact' };
  const textBtn = p.text_block
    ? (p.text_block === 'no_consent'
        ? `<button onclick="grantSmsConsent(${j(p.id)})" title="Record express SMS consent" class="text-xs px-2 py-1 bg-gray-800 text-gray-500 rounded border border-gray-700 hover:text-white">💬 SMS 🔒</button>`
        : `<button disabled title="${textReasonMap[p.text_block] || p.text_block}" class="text-xs px-2 py-1 bg-gray-800/50 text-gray-600 rounded border border-gray-800 cursor-not-allowed">💬 ${textReasonMap[p.text_block] || 'blocked'}</button>`)
    : `<button onclick="logTouch(${j(p.id)}, 'text', this)" class="text-xs px-2 py-1 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded border border-gray-700">💬 Text</button>`;

  return `
  <div class="bg-gray-900 border ${tier.borderColor} rounded-xl p-4 hover:brightness-105 transition">
    <div class="flex items-start justify-between gap-3 flex-wrap">
      <div class="flex-1 min-w-0">
        <div class="flex items-center gap-1.5 flex-wrap mb-1.5">
          <span class="${tier.badgeBg} ${tier.textColor} text-xs px-2 py-0.5 rounded-full font-bold">${tier.icon} ${tier.label}</span>
          ${segMeta ? `<span class="bg-gray-800 text-gray-300 text-xs px-2 py-0.5 rounded-full">${segMeta.icon} ${segMeta.label}</span>` : ''}
          ${incBadge}${deltaBadge}${bpsBadge}${spanishBadge}${stalledBadge}
        </div>
        <div class="text-base font-bold text-gray-100 truncate">${name}</div>
        <div class="text-sm text-gray-400 mt-0.5 truncate">🚗 ${current} <span class="text-gray-600">→</span> <span class="text-gray-200">${target}</span></div>
        <div class="flex flex-wrap items-center gap-3 mt-2 text-xs text-gray-500">
          ${phone ? `<a href="tel:${phone}" class="hover:text-blue-400">📞 ${phone}</a>` : ''}
          ${p.email ? `<a href="mailto:${p.email}" class="hover:text-blue-400 truncate max-w-44">✉ ${p.email}</a>` : '<span class="text-gray-700 italic">no email</span>'}
          ${orphanBadge}
          ${p.redemption_code ? `<span class="font-mono text-gray-600">#${p.redemption_code}</span>` : ''}
          ${p.showroom_link ? `<a href="${p.showroom_link}" target="_blank" class="text-mazda-red hover:underline">Showroom ↗</a>` : ''}
        </div>
        ${p.city ? `<div class="text-xs text-gray-600 mt-1">${p.city}${p.state ? ', ' + p.state : ''}${p.current_payment != null ? ` · pays ${eMoney(p.current_payment)}/mo` : ''}</div>` : ''}
      </div>
      <div class="flex flex-col items-end gap-2 flex-shrink-0">
        <div class="text-right text-xs text-gray-600">score ${p.priority_score}</div>
        <div class="flex flex-wrap gap-1.5 justify-end max-w-xs">
          ${p.is_orphan ? `<button onclick="claimProspect(${j(p.id)}, ${j(name)})" class="text-xs px-2.5 py-1.5 bg-orange-700 hover:bg-orange-600 text-white rounded-lg font-semibold">＋ Claim</button>` : ''}
          ${p.can_email ? `<button onclick="draftEquityEmail(${j(p.id)}, ${j(name)}, ${j(p.email)}, ${j(target)}, this)" class="text-xs px-2.5 py-1.5 bg-mazda-red hover:bg-red-700 text-white rounded-lg font-semibold">✍ Draft</button>` : ''}
          <button onclick="logTouch(${j(p.id)}, 'call', this)" class="text-xs px-2 py-1 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded border border-gray-700">📞 Log Call</button>
          ${textBtn}
          ${p.can_email ? `<button onclick="logTouch(${j(p.id)}, 'email', this)" class="text-xs px-2 py-1 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded border border-gray-700">✉ Log Email</button>` : ''}
          <button onclick="markEquityStatus(${j(p.id)}, 'sold', this)" class="text-xs px-2 py-1 bg-green-900/50 hover:bg-green-800 text-green-300 rounded border border-green-800">✓ Sold</button>
          <button onclick="markEquityStatus(${j(p.id)}, 'lost', this)" class="text-xs px-2 py-1 bg-gray-800 hover:bg-gray-700 text-gray-500 rounded border border-gray-800">✕</button>
        </div>
      </div>
    </div>
  </div>`;
}

async function claimProspect(id, name) {
  const sp = prompt(`Assign ${name} to which salesperson?`);
  if (!sp) return;
  await fetch(`/api/equity/${id}/assign`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ salesperson: sp }),
  });
  await loadEquityData(true);
}

async function draftEquityEmail(id, name, email, vehicle, btn) {
  if (!email) return;
  const orig = btn.textContent; btn.textContent = '⏳'; btn.disabled = true;
  try {
    const res = await fetch(`/api/equity/${id}/draft`, { method: 'POST' }).then(r => r.json());
    if (res.error) throw new Error(res.error);
    showLeadDraftModal({ name, email, vehicle, subject: res.subject, body: res.body });
    btn.textContent = '✓'; setTimeout(() => { btn.textContent = orig; btn.disabled = false; }, 2500);
  } catch (err) {
    btn.textContent = '⚠'; btn.disabled = false;
    setTimeout(() => { btn.textContent = orig; }, 2500);
    console.error('[EquityDraft]', err.message);
  }
}

async function logTouch(id, channel, btn) {
  const orig = btn.textContent; btn.textContent = '⏳'; btn.disabled = true;
  try {
    const res = await fetch(`/api/equity/${id}/touch`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel }),
    }).then(r => r.json());
    if (res.error) throw new Error(res.error);
    btn.textContent = '✓ logged';
    // refresh stats/worklist quietly
    setTimeout(() => loadEquityData(true), 800);
  } catch (err) {
    btn.textContent = '⚠'; btn.disabled = false;
    alert('Could not log touch: ' + err.message);
    setTimeout(() => { btn.textContent = orig; }, 2000);
  }
}

async function grantSmsConsent(id) {
  if (!confirm('Confirm you have express written SMS consent on file for this customer?')) return;
  await fetch(`/api/equity/${id}/consent`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sms_consent: true }),
  });
  await loadEquityData(true);
}

async function markEquityStatus(id, status, btn) {
  if (status === 'lost' && !confirm('Mark this prospect as lost / not interested?')) return;
  btn.disabled = true;
  await fetch(`/api/equity/${id}/status`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status }),
  });
  await loadEquityData(true);
}

// ─── Equity CSV Import ─────────────────────────────────────────────────────────

let pendingEquityCSV = null;

function openEquityImport() { document.getElementById('equity-import-modal')?.classList.remove('hidden'); resetEquityImport(); }
function closeEquityImport(e) {
  if (!e || e.target === document.getElementById('equity-import-modal')) {
    document.getElementById('equity-import-modal')?.classList.add('hidden');
  }
}
function handleEquityDrop(e) {
  e.preventDefault();
  document.getElementById('equity-dropzone')?.classList.remove('border-mazda-red');
  const file = e.dataTransfer?.files?.[0]; if (file) readEquityFile(file);
}
function handleEquityFileInput(input) { const file = input.files?.[0]; if (file) readEquityFile(file); }
function readEquityFile(file) {
  const reader = new FileReader();
  reader.onload = async (e) => { pendingEquityCSV = { text: e.target.result, name: file.name }; await previewEquity(); };
  reader.readAsText(file);
}

async function previewEquity() {
  const previewEl = document.getElementById('equity-import-preview');
  const infoEl    = document.getElementById('equity-import-info');
  document.getElementById('equity-import-result')?.classList.add('hidden');
  previewEl?.classList.remove('hidden');
  infoEl.textContent = 'Analyzing…';
  try {
    const res = await fetch('/api/equity/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ csv: pendingEquityCSV.text, preview: true }),
    }).then(r => r.json());
    if (res.error && !res.count) { infoEl.innerHTML = `<span class="text-red-400">⚠ ${res.error}</span>`; return; }
    infoEl.innerHTML = `
      <div class="text-green-400 font-bold">✓ ${res.count} ${res.listType} prospects detected</div>
      <div class="text-xs text-gray-500 mt-1">${res.orphans ?? 0} orphans · ${res.withIncentive ?? 0} with a private incentive · from <strong class="text-gray-400">${pendingEquityCSV.name}</strong></div>
      ${res.sample?.length ? `<div class="text-xs text-gray-600 mt-2 font-mono">${res.sample.map(s => `${s.full_name} — ${s.current || '?'} → ${s.target || '?'}${s.incentive ? ' · ' + s.incentive : ''}${s.bps ? ' · BPS ' + s.bps : ''}`).join('<br>')}</div>` : ''}`;
  } catch (err) {
    infoEl.innerHTML = `<span class="text-red-400">⚠ ${err.message}</span>`;
  }
}

async function confirmEquityImport() {
  if (!pendingEquityCSV) return;
  const btn = document.querySelector('[onclick="confirmEquityImport()"]');
  if (btn) { btn.textContent = '⏳ Importing…'; btn.disabled = true; }
  const resultEl = document.getElementById('equity-import-result');
  try {
    const res = await fetch('/api/equity/import', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ csv: pendingEquityCSV.text, preview: false, sourceFile: pendingEquityCSV.name }),
    }).then(r => r.json());
    if (res.error && !res.count) {
      resultEl.innerHTML = `<div class="bg-red-950/40 border border-red-800 rounded-xl px-4 py-3 text-sm text-red-400">⚠ ${res.error}</div>`;
    } else {
      resultEl.innerHTML = `
        <div class="bg-green-950/40 border border-green-800 rounded-xl px-4 py-4 space-y-1">
          <div class="text-sm font-bold text-green-400">✓ Imported ${res.listType} list</div>
          <div class="text-xs text-gray-400">${res.inserted} new · ${res.updated} updated · ${res.merged} cross-list merges · ${res.skipped} skipped</div>
        </div>`;
      document.getElementById('equity-import-preview')?.classList.add('hidden');
      pendingEquityCSV = null;
      setTimeout(async () => { closeEquityImport(); equityCache = null; await loadEquityData(true); }, 1800);
    }
    resultEl?.classList.remove('hidden');
  } catch (err) {
    resultEl.innerHTML = `<div class="bg-red-950/40 border border-red-800 rounded-xl px-4 py-3 text-sm text-red-400">⚠ ${err.message}</div>`;
    resultEl?.classList.remove('hidden');
  } finally {
    if (btn) { btn.textContent = '✓ Import'; btn.disabled = false; }
  }
}

function resetEquityImport() {
  pendingEquityCSV = null;
  document.getElementById('equity-import-preview')?.classList.add('hidden');
  document.getElementById('equity-import-result')?.classList.add('hidden');
  document.getElementById('equity-import-info').textContent = '';
  const fi = document.getElementById('equity-file-input'); if (fi) fi.value = '';
}

// ─── GM CTA (inventory-aware, one-click draft) ────────────────────────────────
// Authors a General-Manager-level CTA from a customer's own context + live
// inventory, then opens the existing draft modal. Never sends (human sends).

async function draftGmCta(ctx, btn) {
  const orig = btn ? btn.textContent : null;
  if (btn) { btn.textContent = '⏳ Writing…'; btn.disabled = true; }
  try {
    const res = await fetch('/api/cta/draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(ctx),
    }).then(r => r.json());
    if (res.error) throw new Error(res.error);

    const matchNote = (res.matches && res.matches.length)
      ? res.matches.slice(0, 2).map(m => m.display_name).join('  ·  ')
      : 'no exact match — offer to source it';
    showLeadDraftModal({
      name: res.to_name || ctx.to_name, email: res.to || ctx.to,
      vehicle: matchNote, subject: res.subject, body: res.body,
    });
    if (btn) { btn.textContent = '✓ CTA Ready'; setTimeout(() => { btn.textContent = orig; btn.disabled = false; }, 2500); }
  } catch (err) {
    if (btn) { btn.textContent = '⚠ Failed'; btn.disabled = false; setTimeout(() => { btn.textContent = orig; }, 3000); }
    alert('GM CTA failed: ' + err.message);
  }
}

function draftGmCtaFromDetail(btn) {
  const e = window._detailEmail;
  if (!e) return;
  draftGmCta({
    to: e.from_address,
    to_name: e.from_name || e.from_address,
    source: 'email',
    message: `${e.subject || ''}\n\n${(e.body_text || '').slice(0, 1500)}`,
  }, btn);
}

// ─── Inventory View (live new-car inventory off the dealer site) ───────────────

let inventoryCache    = null;   // { vehicles, stats }
let inventoryModelFilter = null;

async function loadInventoryData(force = false) {
  if (inventoryCache && !force) { renderInventory(); return; }
  document.getElementById('inventory-loading')?.classList.remove('hidden');
  document.getElementById('inventory-list')?.classList.add('hidden');
  try {
    const [listRes, stats] = await Promise.all([
      fetch('/api/inventory?limit=500').then(r => r.json()),
      fetch('/api/inventory/stats').then(r => r.json()),
    ]);
    inventoryCache = { vehicles: listRes.vehicles ?? [], stats };
    const ts = stats.fetchedAt ? new Date(stats.fetchedAt).toLocaleTimeString() : '—';
    document.getElementById('inventory-last-updated').textContent = 'Lot synced ' + ts;
    renderInventory();
  } catch (err) {
    document.getElementById('inventory-loading').innerHTML =
      `<div class="text-red-400 text-sm">Failed to load inventory: ${err.message}</div>`;
  }
}

async function refreshInventoryNow(btn) {
  if (btn) { btn.textContent = '⏳ Pulling…'; btn.disabled = true; }
  try {
    await fetch('/api/inventory/refresh', { method: 'POST' });
    inventoryCache = null;
    await loadInventoryData(true);
  } finally {
    if (btn) { btn.textContent = '↻ Re-pull lot'; btn.disabled = false; }
  }
}

function renderInventory() {
  document.getElementById('inventory-loading')?.classList.add('hidden');
  const { vehicles, stats } = inventoryCache;

  // Stat tiles
  const statsEl = document.getElementById('inventory-stats');
  if (statsEl) statsEl.innerHTML = [
    { big: stats.totalCount ?? vehicles.length, sub: 'on the lot', color: 'text-gray-100' },
    { big: stats.inStock ?? '—', sub: 'in stock', color: 'text-green-400' },
    { big: stats.inTransit ?? '—', sub: 'in transit', color: 'text-blue-400' },
    { big: Object.keys(stats.byModel ?? {}).length, sub: 'models', color: 'text-mazda-red' },
  ].map(s => `
    <div class="bg-gray-900 border border-gray-800 rounded-xl p-3 text-center">
      <div class="text-2xl font-bold ${s.color} tabular-nums">${s.big}</div>
      <div class="text-xs text-gray-500 mt-0.5">${s.sub}</div>
    </div>`).join('');

  // Model filter chips
  const chipsEl = document.getElementById('inventory-model-chips');
  if (chipsEl) {
    const models = Object.entries(stats.byModel ?? {}).sort((a, b) => b[1] - a[1]);
    chipsEl.innerHTML = `<button onclick="setInventoryModel(null)"
        class="text-xs px-2.5 py-1 rounded-lg font-semibold border transition ${inventoryModelFilter == null ? 'bg-mazda-red text-white border-mazda-red' : 'bg-gray-800 text-gray-400 border-gray-700 hover:text-white'}">All</button>`
      + models.map(([m, n]) => `<button onclick="setInventoryModel('${m.replace(/'/g, "\\'")}')"
        class="text-xs px-2.5 py-1 rounded-lg font-semibold border transition ${inventoryModelFilter === m ? 'bg-mazda-red text-white border-mazda-red' : 'bg-gray-800 text-gray-400 border-gray-700 hover:text-white'}">${m} <span class="opacity-70">${n}</span></button>`).join('');
  }

  filterInventory();
}

function setInventoryModel(m) { inventoryModelFilter = m; renderInventory(); }

function filterInventory() {
  if (!inventoryCache) return;
  const search = (document.getElementById('inventory-search')?.value ?? '').trim().toLowerCase();
  let rows = inventoryCache.vehicles.slice();
  if (inventoryModelFilter) rows = rows.filter(v => v.model === inventoryModelFilter);
  if (search) rows = rows.filter(v =>
    `${v.display_name} ${v.ext_color} ${v.stock_number} ${v.vin}`.toLowerCase().includes(search));

  const listEl = document.getElementById('inventory-list');
  const total = inventoryCache.vehicles.length;
  const countLine = `<div class="text-xs text-gray-500 mb-1">${rows.length} of ${total} vehicles</div>`;
  listEl.innerHTML = countLine + `<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">${rows.map(renderVehicleCard).join('')}</div>`;
  listEl.classList.remove('hidden');
}

function renderVehicleCard(v) {
  const statusBadge = v.in_stock
    ? '<span class="bg-green-950/60 border border-green-700/50 text-green-400 text-xs px-2 py-0.5 rounded-full font-semibold">In stock</span>'
    : v.in_transit
    ? '<span class="bg-blue-950/60 border border-blue-700/50 text-blue-300 text-xs px-2 py-0.5 rounded-full font-semibold">In transit</span>'
    : '<span class="text-xs text-gray-600">—</span>';
  return `
  <div class="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden hover:border-gray-700 transition">
    ${v.image_url ? `<a href="${v.vdp_url || '#'}" target="_blank"><img src="${v.image_url}" alt="" loading="lazy" class="w-full h-36 object-cover bg-gray-800"></a>` : ''}
    <div class="p-3 space-y-1.5">
      <div class="flex items-start justify-between gap-2">
        <div class="text-sm font-bold text-gray-100 leading-tight">${v.display_name}</div>
        ${statusBadge}
      </div>
      <div class="text-xs text-gray-500">${v.ext_color || ''}${v.int_color ? ` · ${v.int_color}` : ''}</div>
      <div class="flex items-center justify-between pt-1">
        <div class="text-sm font-semibold text-gray-200">${v.price ? '$' + Number(v.price).toLocaleString() : '—'}<span class="text-xs text-gray-600 font-normal"> MSRP</span></div>
        <div class="text-xs text-gray-600 font-mono">${v.stock_number || ''}</div>
      </div>
      ${v.vdp_url ? `<a href="${v.vdp_url}" target="_blank" class="block text-center text-xs px-2 py-1 mt-1 bg-gray-800 hover:bg-gray-700 text-gray-400 hover:text-white rounded-lg transition border border-gray-700">View on site ↗</a>` : ''}
    </div>
  </div>`;
}

loadEmails();
setInterval(loadEmails, 60_000);
setFilter('ALL');
