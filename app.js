(() => {
  const PREFS_KEY = 'bubt_faculty_prefs_v2';

  // Creator attribution — update facebookUrl & name anytime
  const CREATOR_CONFIG = {
    name: 'Mahim',
    facebookUrl: 'https://www.facebook.com/ayans.fuego'
  };

  const CRITERIA = [
    { key: 'clarity', label: 'Teaching Clarity', hint: 'Explains concepts clearly' },
    { key: 'fairness', label: 'Grading Fairness', hint: 'Fair marking & clear rubric' },
    { key: 'approachability', label: 'Approachability', hint: 'Helpful in class & office hours' },
    { key: 'workload', label: 'Workload Balance', hint: 'Reasonable assignments & exams' }
  ];

  const PRESET_TAGS = [
    { id: 'clear-lectures', label: 'Clear Lectures' },
    { id: 'fair-grader', label: 'Fair Grader' },
    { id: 'exam-slides', label: 'Exam From Slides' },
    { id: 'chill-class', label: 'Chill Class' },
    { id: 'helpful-office', label: 'Helpful in Office Hours' },
    { id: 'concept-heavy', label: 'Concept Heavy' },
    { id: 'strict-attendance', label: 'Strict Attendance' },
    { id: 'project-heavy', label: 'Project Focused' },
    { id: 'tough-grader', label: 'Tough Grader' },
    { id: 'engaging', label: 'Engaging Style' }
  ];

  const prefs = loadPrefs();
  let allFaculty = [];
  let sources = [];
  let lastAutoSyncAt = null;
  let autoSyncHours = 6;
  let activeDept = 'All';
  let activeRole = 'academic';
  let searchQuery = '';
  let sortMode = 'directory';
  let viewMode = prefs.viewMode || 'grid';
  let ratedOnly = false;
  let selectedFacId = null;

  // Rating form working values
  let formScores = { clarity: 4, fairness: 4, approachability: 4, workload: 4 };
  let formTakeAgain = true;
  let formTags = [];

  // DOM
  const deptListEl = document.getElementById('deptList');
  const facultyContainer = document.getElementById('facultyContainer');
  const loadingState = document.getElementById('loadingState');
  const emptyState = document.getElementById('emptyState');
  const searchInput = document.getElementById('searchInput');
  const clearSearchBtn = document.getElementById('clearSearchBtn');
  const sortSelect = document.getElementById('sortSelect');
  const ratedOnlyCheck = document.getElementById('ratedOnlyCheck');
  const contextTitle = document.getElementById('contextTitle');
  const contextMeta = document.getElementById('contextMeta');
  const sourceFootnote = document.getElementById('sourceFootnote');

  const drawerBackdrop = document.getElementById('drawerBackdrop');
  const syncDialog = document.getElementById('syncDialog');
  const verifyDialog = document.getElementById('verifyDialog');

  function loadPrefs() {
    try {
      const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
      return {
        style: 'paper',
        viewMode: 'grid',
        email: '',
        studentIdMasked: '',
        sessionToken: '',
        myVotes: {},
        ...saved
      };
    } catch {
      return {
        style: 'paper',
        viewMode: 'grid',
        email: '',
        studentIdMasked: '',
        sessionToken: '',
        myVotes: {}
      };
    }
  }

  function isVerified() {
    return Boolean(prefs.sessionToken && prefs.email);
  }

  function savePrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch {}
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toast(msg) {
    const bar = document.getElementById('toastBar');
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    bar.appendChild(el);
    setTimeout(() => el.remove(), 2800);
  }

  function classifyRole(roleStr) {
    const r = (roleStr || '').toLowerCase();
    if (r.includes('lab') || r.includes('office') || r.includes('assistant officer') || r.includes('technician') || r.includes('coordinator')) {
      return 'staff';
    }
    if (r.includes('assistant professor')) return 'assistant';
    if (r.includes('professor')) return 'professor';
    if (r.includes('lecturer')) return 'lecturer';
    return 'academic';
  }

  function matchesRoleFilter(fac, filter) {
    if (filter === 'all') return true;
    const cat = classifyRole(fac.role);
    if (filter === 'academic') return cat !== 'staff';
    return cat === filter;
  }

  function computeMetrics(fac) {
    const n = fac.ratingsCount || 0;
    if (n === 0) {
      return { overall: null, takeAgainPct: null, avgByKey: {}, topTags: [] };
    }
    const avgByKey = {};
    let total = 0;
    CRITERIA.forEach((c) => {
      const avg = (fac.sums?.[c.key] || 0) / n;
      avgByKey[c.key] = avg;
      total += avg;
    });
    const overall = total / CRITERIA.length;
    const takeAgainPct = Math.round(((fac.takeAgainYes || 0) / n) * 100);
    const topTags = Object.entries(fac.tags || {})
      .filter(([, count]) => count > 0)
      .sort((a, b) => b[1] - a[1]);
    return { overall, takeAgainPct, avgByKey, topTags };
  }

  function tagLabel(id) {
    const found = PRESET_TAGS.find((t) => t.id === id);
    return found ? found.label : id;
  }

  function applyStyle(styleName) {
    document.documentElement.setAttribute('data-style', styleName);
    prefs.style = styleName;
    savePrefs();
    document.querySelectorAll('[data-ui-style]').forEach((b) => {
      b.classList.toggle('active', b.dataset.uiStyle === styleName);
    });
  }

  function applyViewMode(mode) {
    viewMode = mode;
    prefs.viewMode = mode;
    savePrefs();
    document.querySelectorAll('[data-view]').forEach((b) => {
      b.classList.toggle('active', b.dataset.view === mode);
    });
    renderDirectory();
  }

  function renderVerifyUI() {
    const dot = document.getElementById('verifyDot');
    const title = document.getElementById('verifyTitle');
    const sub = document.getElementById('verifySub');
    const disconnectBtn = document.getElementById('disconnectEmailBtn');

    if (isVerified()) {
      dot.classList.add('verified');
      title.textContent = 'Verified Student';
      sub.textContent = prefs.email;
      disconnectBtn.classList.remove('hidden');
      document.getElementById('emailInput').value = prefs.email;
    } else {
      dot.classList.remove('verified');
      title.textContent = 'Verify BUBT Email';
      sub.textContent = 'Required to rate (@bubt.edu.bd)';
      disconnectBtn.classList.add('hidden');
    }
  }

  function renderSidebar() {
    const depts = ['All', ...Array.from(new Set(allFaculty.map((f) => f.dept)))];
    if (!depts.includes(activeDept)) activeDept = 'All';

    deptListEl.innerHTML = depts
      .map((d) => {
        const count = d === 'All'
          ? allFaculty.length
          : allFaculty.filter((f) => f.dept === d).length;
        return `
          <button class="nav-item ${d === activeDept ? 'active' : ''}" data-dept="${esc(d)}">
            <span>${esc(d === 'All' ? 'All Departments' : d)}</span>
            <span class="nav-count">${count}</span>
          </button>
        `;
      })
      .join('');

    const deptSubset = activeDept === 'All'
      ? allFaculty
      : allFaculty.filter((f) => f.dept === activeDept);

    document.getElementById('countAcademic').textContent = deptSubset.filter((f) => matchesRoleFilter(f, 'academic')).length;
    document.getElementById('countProf').textContent = deptSubset.filter((f) => matchesRoleFilter(f, 'professor')).length;
    document.getElementById('countAsst').textContent = deptSubset.filter((f) => matchesRoleFilter(f, 'assistant')).length;
    document.getElementById('countLect').textContent = deptSubset.filter((f) => matchesRoleFilter(f, 'lecturer')).length;
    document.getElementById('countStaff').textContent = deptSubset.filter((f) => matchesRoleFilter(f, 'staff')).length;
    document.getElementById('countAll').textContent = deptSubset.length;

    document.querySelectorAll('#roleList [data-role]').forEach((b) => {
      b.classList.toggle('active', b.dataset.role === activeRole);
    });

    if (sources.length > 0) {
      const syncedStr = lastAutoSyncAt
        ? new Date(lastAutoSyncAt * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        : 'just now';
      sourceFootnote.textContent = `${sources.length} BUBT depts synced · Auto-sync every ${autoSyncHours}h (last ${syncedStr})`;
      const deptCountEl = document.getElementById('mastheadDeptCount');
      const profCountEl = document.getElementById('mastheadProfileCount');
      if (deptCountEl) deptCountEl.textContent = sources.length;
      if (profCountEl) profCountEl.textContent = allFaculty.length;
    } else {
      sourceFootnote.textContent = 'No directory synced yet';
    }
  }

  function avatarHtml(fac) {
    if (fac.photo) {
      return `<img src="${esc(fac.photo)}" alt="${esc(fac.name)}" loading="lazy" onerror="this.remove();" />`;
    }
    return esc(fac.code.slice(0, 4));
  }

  function renderDirectory() {
    const q = searchQuery.trim().toLowerCase();

    let list = allFaculty.filter((f) => {
      if (activeDept !== 'All' && f.dept !== activeDept) return false;
      if (!matchesRoleFilter(f, activeRole)) return false;
      if (ratedOnly && (f.ratingsCount || 0) === 0) return false;
      if (!q) return true;
      return (
        f.name.toLowerCase().includes(q) ||
        f.code.toLowerCase().includes(q) ||
        f.role.toLowerCase().includes(q) ||
        f.dept.toLowerCase().includes(q)
      );
    });

    if (sortMode === 'rating') {
      list = [...list].sort((a, b) => {
        const ma = computeMetrics(a).overall ?? -1;
        const mb = computeMetrics(b).overall ?? -1;
        if (mb !== ma) return mb - ma;
        return (b.ratingsCount || 0) - (a.ratingsCount || 0);
      });
    } else if (sortMode === 'mostRated') {
      list = [...list].sort((a, b) => (b.ratingsCount || 0) - (a.ratingsCount || 0));
    } else if (sortMode === 'name') {
      list = [...list].sort((a, b) => a.name.localeCompare(b.name));
    }

    contextTitle.textContent = activeDept === 'All' ? 'All Synced Faculty' : `${activeDept} Faculty`;
    const ratedTotal = list.reduce((sum, f) => sum + (f.ratingsCount || 0), 0);
    contextMeta.textContent = `${list.length} profiles · ${ratedTotal} ratings logged`;

    if (list.length === 0) {
      facultyContainer.innerHTML = '';
      facultyContainer.className = '';
      emptyState.classList.remove('hidden');
      return;
    }

    emptyState.classList.add('hidden');

    if (viewMode === 'list') {
      facultyContainer.className = 'faculty-list';
      const header = `
        <div class="list-header">
          <span></span>
          <span>Code</span>
          <span>Name</span>
          <span class="list-col-role">Designation</span>
          <span>Rating</span>
          <span class="list-col-cta"></span>
        </div>
      `;
      const rows = list
        .map((f) => {
          const m = computeMetrics(f);
          const scoreStr = m.overall !== null
            ? `<span class="score-num">${m.overall.toFixed(1)}</span> <span class="score-sub">(${f.ratingsCount})</span>`
            : `<span class="score-num unrated">No ratings</span>`;
          return `
            <div class="list-row" data-fac-id="${esc(f.id)}">
              <div class="fac-photo-wrap">${avatarHtml(f)}</div>
              <div><span class="mono-code">${esc(f.code)}</span></div>
              <div class="fac-name">${esc(f.name)}</div>
              <div class="fac-role list-col-role">${esc(f.role)}</div>
              <div class="score-readout">${scoreStr}</div>
              <div class="list-col-cta">
                <button class="rate-link-btn" data-rate-id="${esc(f.id)}">Rate</button>
              </div>
            </div>
          `;
        })
        .join('');
      facultyContainer.innerHTML = header + rows;
      setupScrollReveals();
      return;
    }

    facultyContainer.className = 'faculty-grid';
    facultyContainer.innerHTML = list
      .map((f) => {
        const m = computeMetrics(f);
        const topTagsHtml = m.topTags.length
          ? `<div class="card-tags-row">${m.topTags
              .slice(0, 2)
              .map(([tid, cnt]) => `<span class="mini-tag">${esc(tagLabel(tid))} · ${cnt}</span>`)
              .join('')}</div>`
          : '';

        const scoreHtml = m.overall !== null
          ? `<div class="score-readout"><span class="score-num">${m.overall.toFixed(1)}</span><span class="score-sub">/ 5 · ${f.ratingsCount} rating${f.ratingsCount > 1 ? 's' : ''}</span></div>`
          : `<div class="score-readout"><span class="score-num unrated">Not rated yet</span></div>`;

        return `
          <article class="fac-card" data-fac-id="${esc(f.id)}">
            <div class="fac-top">
              <div class="fac-photo-wrap">${avatarHtml(f)}</div>
              <div class="fac-info">
                <div class="fac-code-line">
                  <span class="mono-code">${esc(f.code)}</span>
                  <span class="dept-tag">${esc(f.dept)}</span>
                </div>
                <h3 class="fac-name" title="${esc(f.name)}">${esc(f.name)}</h3>
                <div class="fac-role" title="${esc(f.role)}">${esc(f.role)}</div>
              </div>
            </div>
            ${topTagsHtml}
            <div class="fac-bottom">
              ${scoreHtml}
              <button class="rate-link-btn" data-rate-id="${esc(f.id)}">Rate</button>
            </div>
          </article>
        `;
      })
      .join('');
    setupScrollReveals();
  }

  let revealObserver = null;

  function setupScrollReveals() {
    if (revealObserver) revealObserver.disconnect();
    const targets = facultyContainer.querySelectorAll('.fac-card, .list-row');
    if (!('IntersectionObserver' in window) || targets.length === 0) return;

    revealObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.remove('reveal-pending');
            entry.target.classList.add('reveal-visible');
            revealObserver.unobserve(entry.target);
          }
        });
      },
      { rootMargin: '0px 0px -24px 0px', threshold: 0.05 }
    );

    targets.forEach((el, idx) => {
      // Immediately reveal items already near top of fold; animate scrolled-in items
      if (idx < 12) {
        el.classList.add('reveal-visible');
      } else {
        el.classList.add('reveal-pending');
        revealObserver.observe(el);
      }
    });
  }

  function initScrollEffects() {
    const toolbar = document.getElementById('stickyToolbar');
    const masthead = document.getElementById('campusMasthead');
    const progressBar = document.getElementById('scrollProgressBar');
    let ticking = false;

    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        const y = window.scrollY || 0;
        const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
        const pct = Math.min(100, Math.max(0, (y / maxScroll) * 100));
        if (progressBar) progressBar.style.width = `${pct}%`;

        const threshold = masthead ? Math.max(70, masthead.offsetHeight - 24) : 100;
        if (toolbar) toolbar.classList.toggle('is-scrolled', y > threshold);

        if (masthead) {
          const fade = Math.max(0.25, 1 - y / 260);
          const shift = Math.min(14, y * 0.06);
          masthead.style.opacity = String(fade);
          masthead.style.transform = `translateY(-${shift}px)`;
        }
        ticking = false;
      });
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }

  function initCreatorFooter() {
    const link = document.getElementById('creatorFacebookLink');
    const nameEl = document.getElementById('creatorNameLabel');
    if (link) link.href = CREATOR_CONFIG.facebookUrl;
    if (nameEl) nameEl.textContent = CREATOR_CONFIG.name;
  }

  // Drawer
  function openDrawer(facId, tab = 'summary') {
    const fac = allFaculty.find((f) => f.id === facId);
    if (!fac) return;
    selectedFacId = facId;

    document.getElementById('drawerAvatar').innerHTML = avatarHtml(fac);
    document.getElementById('drawerCode').textContent = fac.code;
    document.getElementById('drawerDept').textContent = fac.dept;
    document.getElementById('drawerName').textContent = fac.name;
    document.getElementById('drawerRole').textContent = [fac.role, ...(fac.extraRoles || [])].join(' · ');
    document.getElementById('drawerProfileLink').href = fac.profileUrl || fac.sourceUrl;

    renderSummaryPanel(fac);
    prepareRateForm(fac);
    switchDrawerTab(tab);
    drawerBackdrop.classList.remove('hidden');
  }

  function renderSummaryPanel(fac) {
    const panel = document.getElementById('panelSummary');
    const m = computeMetrics(fac);

    if (m.overall === null) {
      panel.innerHTML = `
        <div class="unrated-callout">
          <p>No student ratings recorded for <strong>${esc(fac.name)}</strong> yet. Drop the first structured rating — takes 5 seconds and stays completely anonymous.</p>
          <button class="btn-solid" id="jumpToRateBtn">Give First Rating</button>
        </div>
        <div class="subhead">Source Directory</div>
        <div style="font-family:var(--font-mono);font-size:0.76rem;color:var(--ink-muted);word-break:break-all;">${esc(fac.sourceUrl)}</div>
      `;
      document.getElementById('jumpToRateBtn').addEventListener('click', () => switchDrawerTab('rate'));
      return;
    }

    const metersHtml = CRITERIA.map((c) => {
      const avg = m.avgByKey[c.key] || 0;
      const pct = Math.round((avg / 5) * 100);
      return `
        <div>
          <div class="meter-head">
            <span>${esc(c.label)}</span>
            <span>${avg.toFixed(1)} / 5</span>
          </div>
          <div class="meter-track"><div class="meter-fill" style="width:${pct}%"></div></div>
        </div>
      `;
    }).join('');

    const tagsHtml = m.topTags.length
      ? m.topTags
          .map(([tid, cnt]) => `<span class="tag-stat">${esc(tagLabel(tid))}<b>${cnt}</b></span>`)
          .join('')
      : `<span style="font-size:0.82rem;color:var(--ink-faint);">No tags selected yet</span>`;

    panel.innerHTML = `
      <div class="summary-metrics">
        <div class="sum-cell">
          <strong>${m.overall.toFixed(1)}</strong>
          <span>Overall / 5</span>
        </div>
        <div class="sum-cell">
          <strong>${m.takeAgainPct}%</strong>
          <span>Take Again</span>
        </div>
        <div class="sum-cell">
          <strong>${fac.ratingsCount}</strong>
          <span>Ratings</span>
        </div>
      </div>

      <div class="meter-block">${metersHtml}</div>

      <div class="subhead">Structured Tags</div>
      <div class="tag-stat-list">${tagsHtml}</div>
    `;
  }

  function prepareRateForm(fac) {
    const prev = prefs.myVotes?.[fac.id];
    if (prev) {
      formScores = { ...prev.scores };
      formTakeAgain = Boolean(prev.takeAgain);
      formTags = [...(prev.tags || [])];
      document.getElementById('submitRateBtn').textContent = 'Update My Anonymous Rating';
    } else {
      formScores = { clarity: 4, fairness: 4, approachability: 4, workload: 4 };
      formTakeAgain = true;
      formTags = [];
      document.getElementById('submitRateBtn').textContent = 'Submit Anonymous Rating';
    }
    renderRateControls();
  }

  function renderRateControls() {
    document.getElementById('criteriaList').innerHTML = CRITERIA.map((c) => {
      const val = formScores[c.key];
      const nums = [1, 2, 3, 4, 5]
        .map(
          (n) =>
            `<button type="button" class="num-btn ${val === n ? 'active' : ''}" data-ckey="${c.key}" data-cval="${n}">${n}</button>`
        )
        .join('');
      return `
        <div class="crit-item">
          <div>
            <div class="crit-name">${esc(c.label)}</div>
            <div class="crit-hint">${esc(c.hint)}</div>
          </div>
          <div class="num-group">${nums}</div>
        </div>
      `;
    }).join('');

    document.querySelectorAll('[data-take]').forEach((b) => {
      b.classList.toggle('active', (b.dataset.take === 'yes') === formTakeAgain);
    });

    document.getElementById('tagCountText').textContent = `${formTags.length}/3`;
    document.getElementById('tagGrid').innerHTML = PRESET_TAGS.map((t) => {
      const sel = formTags.includes(t.id);
      return `<button type="button" class="tag-option ${sel ? 'selected' : ''}" data-tag="${t.id}">${esc(t.label)}</button>`;
    }).join('');
  }

  function switchDrawerTab(tab) {
    document.querySelectorAll('[data-dtab]').forEach((b) => {
      b.classList.toggle('active', b.dataset.dtab === tab);
    });
    document.getElementById('panelSummary').classList.toggle('hidden', tab !== 'summary');
    const showRate = tab === 'rate';
    const verified = isVerified();
    document.getElementById('rateGateBox').classList.toggle('hidden', !(showRate && !verified));
    document.getElementById('rateForm').classList.toggle('hidden', !(showRate && verified));
  }

  // API Calls
  async function loadFacultyFromServer() {
    loadingState.classList.remove('hidden');
    try {
      const res = await fetch('/api/faculty');
      const data = await res.json();
      allFaculty = data.faculty || [];
      sources = data.sources || [];
      lastAutoSyncAt = data.lastAutoSyncAt || null;
      autoSyncHours = Math.max(1, Math.round((data.autoSyncIntervalSec || 21600) / 3600));
      loadingState.classList.add('hidden');
      renderSidebar();
      renderDirectory();
    } catch (err) {
      loadingState.textContent = 'Could not load faculty directory from local server.';
    }
  }

  async function resyncAllDepartments() {
    const btn = document.getElementById('resyncAllBtn');
    btn.disabled = true;
    btn.textContent = '↻ Syncing all BUBT...';
    try {
      const res = await fetch('/api/sync-all', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Sync failed');
      allFaculty = data.faculty || allFaculty;
      sources = data.sources || sources;
      lastAutoSyncAt = data.lastAutoSyncAt || null;
      renderSidebar();
      renderDirectory();
      toast(`Synced ${data.syncSummary.total} profiles across ${data.syncSummary.departments} BUBT departments`);
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '↻ Re-sync All BUBT';
    }
  }

  async function submitRating(e) {
    e.preventDefault();
    if (!selectedFacId) return;
    if (!isVerified()) {
      openVerifyDialog();
      return;
    }
    const btn = document.getElementById('submitRateBtn');
    btn.disabled = true;

    try {
      const res = await fetch('/api/rate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          facultyId: selectedFacId,
          sessionToken: prefs.sessionToken,
          scores: formScores,
          takeAgain: formTakeAgain,
          tags: formTags
        })
      });
      const data = await res.json();
      if (res.status === 401) {
        prefs.sessionToken = '';
        savePrefs();
        renderVerifyUI();
        switchDrawerTab('rate');
        throw new Error(data.error || 'Please verify your BUBT student account first.');
      }
      if (!res.ok) throw new Error(data.error || 'Error saving rating');

      allFaculty = data.faculty || allFaculty;
      prefs.myVotes = prefs.myVotes || {};
      prefs.myVotes[selectedFacId] = {
        scores: { ...formScores },
        takeAgain: formTakeAgain,
        tags: [...formTags]
      };
      savePrefs();

      const updatedFac = allFaculty.find((f) => f.id === selectedFacId);
      renderSidebar();
      renderDirectory();
      if (updatedFac) renderSummaryPanel(updatedFac);
      switchDrawerTab('summary');
      toast(data.isUpdate ? 'Updated your anonymous rating' : 'Anonymous rating saved');
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  }

  let pendingVerifyEmail = '';

  function openVerifyDialog() {
    document.getElementById('verifyStep1Form').classList.remove('hidden');
    document.getElementById('verifyStep2Form').classList.add('hidden');
    document.getElementById('verifyErrorBox').classList.add('hidden');
    document.getElementById('verifyOtpErrorBox').classList.add('hidden');
    verifyDialog.classList.remove('hidden');
  }

  async function submitSyncUrl(e) {
    e.preventDefault();
    const urlInput = document.getElementById('syncUrlInput');
    const feedback = document.getElementById('syncFeedback');
    const btn = document.getElementById('syncSubmitBtn');
    const url = urlInput.value.trim();
    if (!url) return;

    btn.disabled = true;
    feedback.classList.remove('hidden');
    feedback.textContent = 'Fetching live page from bubt.edu.bd...';

    try {
      const res = await fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Sync failed');

      allFaculty = data.faculty || allFaculty;
      sources = data.sources || sources;
      const sum = data.syncSummary;
      activeDept = sum.dept;
      renderSidebar();
      renderDirectory();
      feedback.textContent = `Synced ${sum.found} profiles from ${sum.dept} (${sum.added} new, ${sum.updated} updated).`;
      toast(`Synced ${sum.found} profiles from ${sum.dept}`);
      setTimeout(() => syncDialog.classList.add('hidden'), 900);
    } catch (err) {
      feedback.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  }

  // Events
  function bindEvents() {
    searchInput.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      clearSearchBtn.classList.toggle('hidden', !searchQuery);
      renderDirectory();
    });

    clearSearchBtn.addEventListener('click', () => {
      searchQuery = '';
      searchInput.value = '';
      clearSearchBtn.classList.add('hidden');
      renderDirectory();
    });

    sortSelect.addEventListener('change', (e) => {
      sortMode = e.target.value;
      renderDirectory();
    });

    ratedOnlyCheck.addEventListener('change', (e) => {
      ratedOnly = e.target.checked;
      renderDirectory();
    });

    document.getElementById('resetFilterBtn').addEventListener('click', () => {
      activeDept = 'All';
      activeRole = 'all';
      searchQuery = '';
      searchInput.value = '';
      ratedOnly = false;
      ratedOnlyCheck.checked = false;
      clearSearchBtn.classList.add('hidden');
      renderSidebar();
      renderDirectory();
    });

    deptListEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-dept]');
      if (!btn) return;
      activeDept = btn.dataset.dept;
      renderSidebar();
      renderDirectory();
    });

    document.getElementById('roleList').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-role]');
      if (!btn) return;
      activeRole = btn.dataset.role;
      renderSidebar();
      renderDirectory();
    });

    document.querySelectorAll('[data-view]').forEach((b) => {
      b.addEventListener('click', () => applyViewMode(b.dataset.view));
    });

    document.querySelectorAll('[data-ui-style]').forEach((b) => {
      b.addEventListener('click', () => applyStyle(b.dataset.uiStyle));
    });

    facultyContainer.addEventListener('click', (e) => {
      const rateBtn = e.target.closest('[data-rate-id]');
      if (rateBtn) {
        e.stopPropagation();
        openDrawer(rateBtn.dataset.rateId, 'rate');
        return;
      }
      const card = e.target.closest('[data-fac-id]');
      if (card) openDrawer(card.dataset.facId, 'summary');
    });

    document.getElementById('closeDrawerBtn').addEventListener('click', () => {
      drawerBackdrop.classList.add('hidden');
    });

    drawerBackdrop.addEventListener('click', (e) => {
      if (e.target === drawerBackdrop) drawerBackdrop.classList.add('hidden');
    });

    document.querySelectorAll('[data-dtab]').forEach((b) => {
      b.addEventListener('click', () => switchDrawerTab(b.dataset.dtab));
    });

    document.getElementById('criteriaList').addEventListener('click', (e) => {
      const b = e.target.closest('.num-btn');
      if (!b) return;
      formScores[b.dataset.ckey] = Number(b.dataset.cval);
      renderRateControls();
    });

    document.querySelectorAll('[data-take]').forEach((b) => {
      b.addEventListener('click', () => {
        formTakeAgain = b.dataset.take === 'yes';
        renderRateControls();
      });
    });

    document.getElementById('tagGrid').addEventListener('click', (e) => {
      const b = e.target.closest('[data-tag]');
      if (!b) return;
      const tid = b.dataset.tag;
      if (formTags.includes(tid)) {
        formTags = formTags.filter((t) => t !== tid);
      } else {
        if (formTags.length >= 3) {
          toast('Maximum 3 tags per rating');
          return;
        }
        formTags.push(tid);
      }
      renderRateControls();
    });

    document.getElementById('rateForm').addEventListener('submit', submitRating);

    // Sync Dialog & Re-sync All
    document.getElementById('resyncAllBtn').addEventListener('click', resyncAllDepartments);

    document.getElementById('openSyncBtn').addEventListener('click', () => {
      document.getElementById('syncFeedback').classList.add('hidden');
      syncDialog.classList.remove('hidden');
    });

    document.getElementById('syncForm').addEventListener('submit', submitSyncUrl);

    document.querySelectorAll('.quick-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        document.getElementById('syncUrlInput').value = chip.dataset.url;
      });
    });

    // Verify Dialog (2-step BUBT Email + 6-digit OTP)
    document.getElementById('openVerifyBtn').addEventListener('click', openVerifyDialog);
    document.getElementById('gateVerifyBtn').addEventListener('click', openVerifyDialog);

    document.getElementById('verifyStep1Form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('emailInput').value.trim().toLowerCase();
      const errBox = document.getElementById('verifyErrorBox');
      const btn = document.getElementById('sendOtpBtn');

      errBox.classList.add('hidden');
      btn.disabled = true;
      try {
        const res = await fetch('/api/auth/request-otp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Invalid university email');

        pendingVerifyEmail = data.email;
        document.getElementById('otpPreviewBanner').textContent = data.devOtp
          ? `${data.message} ${data.devOtp}`
          : data.message;
        document.getElementById('otpInput').value = '';
        document.getElementById('verifyStep1Form').classList.add('hidden');
        document.getElementById('verifyStep2Form').classList.remove('hidden');
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('backToStep1Btn').addEventListener('click', () => {
      document.getElementById('verifyStep2Form').classList.add('hidden');
      document.getElementById('verifyStep1Form').classList.remove('hidden');
    });

    document.getElementById('verifyStep2Form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = document.getElementById('otpInput').value.trim();
      const errBox = document.getElementById('verifyOtpErrorBox');
      const btn = document.getElementById('confirmOtpBtn');

      errBox.classList.add('hidden');
      btn.disabled = true;
      try {
        const res = await fetch('/api/auth/verify-otp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: pendingVerifyEmail, code })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'OTP check failed');

        prefs.email = data.email;
        prefs.studentIdMasked = data.studentIdMasked;
        prefs.sessionToken = data.token;
        savePrefs();
        renderVerifyUI();
        verifyDialog.classList.add('hidden');
        if (!drawerBackdrop.classList.contains('hidden')) {
          switchDrawerTab('rate');
        }
        toast('BUBT student verified! Ratings stay 100% anonymous.');
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      } finally {
        btn.disabled = false;
      }
    });

    document.getElementById('disconnectEmailBtn').addEventListener('click', () => {
      prefs.email = '';
      prefs.studentIdMasked = '';
      prefs.sessionToken = '';
      savePrefs();
      renderVerifyUI();
      verifyDialog.classList.add('hidden');
      if (!drawerBackdrop.classList.contains('hidden')) {
        switchDrawerTab('summary');
      }
      toast('Signed out of student verification');
    });

    document.querySelectorAll('[data-close]').forEach((b) => {
      b.addEventListener('click', () => {
        document.getElementById(b.dataset.close).classList.add('hidden');
      });
    });

    [syncDialog, verifyDialog].forEach((d) => {
      d.addEventListener('click', (e) => {
        if (e.target === d) d.classList.add('hidden');
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        drawerBackdrop.classList.add('hidden');
        syncDialog.classList.add('hidden');
        verifyDialog.classList.add('hidden');
      }
    });
  }

  applyStyle(prefs.style || 'paper');
  applyViewMode(prefs.viewMode || 'grid');
  renderVerifyUI();
  initCreatorFooter();
  initScrollEffects();
  bindEvents();
  loadFacultyFromServer();
})();
