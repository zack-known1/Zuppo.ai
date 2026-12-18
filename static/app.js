/**
 * Zuppo AI Video Studio — Frontend Controller
 * Real Google OAuth Login -> Unified Prompt & Model Dropdown Composer -> Live Preview & MP4 Only
 */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);

  const state = {
    user: null,
    accessVerified: false,
    isAdmin: false,
    googleOAuthConfigured: false,
    redirectUri: '',
    providers: [],
    selectedProvider: 'gemini',
    selectedModel: 'gemini-3.5-flash',
    mode: 'new',
    hasActiveVideo: false,
    canUndo: false,
    canRedo: false,
    selectedClipUid: '',
    playheadSec: 0,
    attachedAudioFile: null,
    attachedMediaRefs: [],
    selectedCharacters: [],
    customCharacters: [],
    videoCharacters: [],
    editingCustomCharId: null,
    activeRunId: null,
    runs: []
  };
  let toastTimerId = null;
  let gateObserver = null;
  let gateWatchdogId = null;

  const SAMPLE_PROMPTS = {
    kisan: 'A poor woodcutter was cutting trees near a river in the forest when his axe accidentally slipped into the deep water. Seeing his honesty, a river spirit appeared and gifted him a golden axe. Joyfully, he returned home.',
    chai: 'Two goofy friends opened a roadside tea and samosa stall. On opening day, the crowd grew so huge that one accidentally mixed salt into the tea! Instead of getting angry, the customer burst out laughing at their hilarious apology.',
    dosti: 'Two friends were walking through a dense forest when a giant bear suddenly appeared. One climbed a tree while the other lay still on the ground holding his breath. The bear sniffed him and walked away. Moral: A true friend never abandons you in danger.'
  };

  async function apiJson(url, opts = {}) {
    const res = await fetch(url, opts);
    const raw = await res.text();
    let data = {};
    try {
      data = JSON.parse(raw);
    } catch {
      data = { detail: raw || `HTTP ${res.status}` };
    }
    if (!res.ok) {
      throw new Error(data.detail || `Request failed (${res.status})`);
    }
    return data;
  }

  function setStatusLog(el, text, mode = '', autoHideMs = 0) {
    if (!el) return;
    const isToast = el.id === 'promptStatusLog';
    if (isToast && toastTimerId) {
      clearTimeout(toastTimerId);
      toastTimerId = null;
    }

    el.innerHTML = '';
    const str = String(text || '');
    const urlRegex = /(https:\/\/[^\s]+)/g;
    let lastIdx = 0;
    let match;
    while ((match = urlRegex.exec(str)) !== null) {
      if (match.index > lastIdx) {
        el.appendChild(document.createTextNode(str.slice(lastIdx, match.index)));
      }
      const a = document.createElement('a');
      a.href = match[1];
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = match[1];
      a.style.color = '#38bdf8';
      a.style.textDecoration = 'underline';
      a.style.wordBreak = 'break-all';
      el.appendChild(a);
      lastIdx = match.index + match[1].length;
    }
    if (lastIdx < str.length) {
      el.appendChild(document.createTextNode(str.slice(lastIdx)));
    }
    el.classList.remove('ok', 'error', 'warn', 'hidden');
    if (mode) el.classList.add(mode);

    const needsReauth = isToast && mode === 'error' && /oauth|expire|permission|unauthenticated|reconnect/i.test(str);
    if (needsReauth) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-reconnect-btn';
      btn.textContent = '🔄 Reconnect Google (1 Click)';
      btn.onclick = ev => {
        ev.stopPropagation();
        savePromptDraft();
        window.location.href = '/api/auth/google/login?redirect=1&reconsent=1';
      };
      el.appendChild(btn);
    }

    const effectiveAutoMs = needsReauth
      ? 16000
      : (autoHideMs > 0 ? autoHideMs : (isToast && (mode === 'ok' || mode === 'error' || mode === 'warn') ? (mode === 'ok' ? 4500 : 9500) : 0));
    if (isToast && effectiveAutoMs > 0) {
      toastTimerId = setTimeout(() => {
        el.classList.add('hidden');
      }, effectiveAutoMs);
    }
  }

  function savePromptDraft() {
    try {
      localStorage.setItem('zuppo_prompt_draft', JSON.stringify({
        story: $('storyTextInput')?.value || '',
        prompt: $('storyPromptInput')?.value || '',
        aspect: $('storyAspectSelect')?.value || '9:16',
        lang: $('storyLangSelect')?.value || 'hinglish',
        dur: $('storyDurationInput')?.value || '',
        handle: $('storyHandleInput')?.value || '@zuppo.ai4'
      }));
    } catch {}
  }

  function autoResizeTextarea(ta, minH = 44, maxH = 150) {
    if (!ta) return;
    ta.style.height = 'auto';
    const nextH = Math.max(minH, Math.min(maxH, ta.scrollHeight));
    ta.style.height = `${nextH}px`;
    ta.style.overflowY = ta.scrollHeight > maxH ? 'auto' : 'hidden';
  }

  function autoResizePrompt() {
    autoResizeTextarea($('storyTextInput'), 54, 150);
    autoResizeTextarea($('storyPromptInput'), 44, 140);
  }

  function restorePromptDraft() {
    try {
      const raw = localStorage.getItem('zuppo_prompt_draft');
      if (!raw) return;
      const d = JSON.parse(raw);
      if (d.story && $('storyTextInput') && !$('storyTextInput').value.trim()) $('storyTextInput').value = d.story;
      if (d.prompt && $('storyPromptInput') && !$('storyPromptInput').value.trim()) $('storyPromptInput').value = d.prompt;
      if (d.aspect && $('storyAspectSelect')) $('storyAspectSelect').value = d.aspect;
      if (d.lang && $('storyLangSelect')) $('storyLangSelect').value = d.lang;
      if (d.dur && $('storyDurationInput')) $('storyDurationInput').value = d.dur;
      if (d.handle && $('storyHandleInput')) $('storyHandleInput').value = d.handle;
      autoResizePrompt();
    } catch {}
  }

  if ($('promptStatusLog')) {
    $('promptStatusLog').onclick = e => {
      if (e.target.tagName !== 'A' && !e.target.classList.contains('toast-reconnect-btn') && !e.target.classList.contains('toast-fallback-btn')) {
        $('promptStatusLog').classList.add('hidden');
      }
    };
  }

  function updateHistoryButtonsUI() {
    if ($('undoEditBtn')) $('undoEditBtn').disabled = !state.canUndo;
    if ($('redoEditBtn')) $('redoEditBtn').disabled = !state.canRedo;
    if ($('modeEditBtn')) {
      $('modeEditBtn').title = state.hasActiveVideo && state.activeRunId
        ? 'Modify ONLY requested scenes/props/subtitles of current video'
        : 'Generate a video first to unlock Edit Current mode';
    }
  }

  async function applyHistoryStep(delta) {
    if (!state.activeRunId) return;
    if ($('undoEditBtn')) $('undoEditBtn').disabled = true;
    if ($('redoEditBtn')) $('redoEditBtn').disabled = true;
    setStatusLog($('promptStatusLog'), `${delta < 0 ? 'Undoing' : 'Redoing'} edit...`);
    try {
      const res = await apiJson(`/api/studio/runs/${encodeURIComponent(state.activeRunId)}/history`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ delta })
      });
      state.activeRunId = res.run_id;
      state.hasActiveVideo = true;
      state.canUndo = Boolean(res.can_undo);
      state.canRedo = Boolean(res.can_redo);
      loadPreviewRun(res);
      await loadRunsHistory();
      setStatusLog($('promptStatusLog'), `✓ Restored "${res.title}" (${res.duration}s)`, 'ok');
    } catch (err) {
      setStatusLog($('promptStatusLog'), `Undo/Redo error: ${err.message}`, 'error');
    } finally {
      updateHistoryButtonsUI();
    }
  }

  if ($('undoEditBtn')) $('undoEditBtn').onclick = () => applyHistoryStep(-1);
  if ($('redoEditBtn')) $('redoEditBtn').onclick = () => applyHistoryStep(1);

  function setComposerMode(mode) {
    const eff = ['new', 'edit', 'clone'].includes(mode) ? mode : 'new';
    state.mode = eff;
    document.querySelectorAll('#composerModeSwitch .mode-pill-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.mode === eff);
    });
    if ($('instrFieldLabel') && $('instrFieldSub') && $('storyPromptInput')) {
      if (eff === 'edit') {
        $('instrFieldLabel').textContent = '🛠 Follow-Up Patch Instruction';
        $('instrFieldSub').textContent = 'Surgical Fix Only';
        $('storyPromptInput').placeholder = 'E.g., "Scene 2 ka background Indian village kar do" or "Bandar ke haath mein mobile phone de do"...';
      } else if (eff === 'clone') {
        $('instrFieldLabel').textContent = '🎯 Reference Video Clone Rules';
        $('instrFieldSub').textContent = 'Match Audio & Scenes';
        $('storyPromptInput').placeholder = 'Attach reference video (+) & explain what watermark/character/language changes to make while matching timing...';
      } else {
        $('instrFieldLabel').textContent = '🎬 Video Instructions & Clone Prompt';
        $('instrFieldSub').textContent = 'Character / Style / Clone';
        $('storyPromptInput').placeholder = 'Explain karein video kaisi banani hai, character kaisa lena hai, style/camera/duration (ya Ctrl+V image/video)...';
      }
    }
    checkConflictBadge();
  }

  if ($('composerModeSwitch')) {
    $('composerModeSwitch').addEventListener('click', e => {
      const btn = e.target.closest('.mode-pill-btn');
      if (!btn) return;
      if (btn.dataset.mode === 'edit' && (!state.hasActiveVideo || !state.activeRunId)) {
        setStatusLog($('promptStatusLog'), 'Generate or select a video from History first before switching to Edit Current mode.', 'warn');
        return;
      }
      setComposerMode(btn.dataset.mode);
    });
  }

  function checkConflictBadge() {
    const badge = $('storyConflictWarn');
    if (!badge) return;
    if (state.mode !== 'new') {
      badge.classList.add('hidden');
      return;
    }
    const s = ($('storyTextInput')?.value || '').toLowerCase();
    const p = ($('storyPromptInput')?.value || '').toLowerCase();
    if (s.length < 20 || p.length < 18) {
      badge.classList.add('hidden');
      return;
    }
    const groups = {
      monkey: ['monkey', 'bandar', 'बंदर'],
      office: ['boss', 'office', 'resume', 'बॉस', 'ऑफिस', 'रिज्यूमे'],
      woodcutter: ['woodcutter', 'lakadhara', 'kulhadi', 'axe', 'लकड़हारा'],
      thief: ['chor', 'thief', 'mobile', 'phone', 'चोर', 'मोबाइल'],
      chai: ['chai', 'tapri', 'tea', 'चाय'],
      forest: ['lion', 'sher', 'bear', 'bhalu', 'शेर', 'भालू']
    };
    const sTags = Object.keys(groups).filter(k => groups[k].some(w => s.includes(w)));
    const pTags = Object.keys(groups).filter(k => groups[k].some(w => p.includes(w)));
    const extra = pTags.filter(t => !sTags.includes(t));
    if (sTags.length && extra.length >= 2) {
      badge.textContent = `⚠ Possible Story vs Instructions mismatch: Story will govern the plot and Instructions will govern visuals/style/duration.`;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }
  ['storyTextInput', 'storyPromptInput'].forEach(id => {
    if ($(id)) $(id).addEventListener('input', checkConflictBadge);
  });
  try { localStorage.removeItem('zuppo_project_history_v1'); } catch {}
  updateHistoryButtonsUI();

  // =========================================================================
  // 1. REAL GOOGLE OAUTH AUTH FLOW (NO FAKE LOGIN)
  // =========================================================================
  async function checkAuthAndBoot() {
    const params = new URLSearchParams(window.location.search);
    const authErr = params.get('auth_error');
    if (authErr) {
      $('homeAuthError').textContent = `Google Sign-In Error: ${authErr}`;
      $('homeAuthError').classList.remove('hidden');
      window.history.replaceState({}, '', '/');
    }

    try {
      const auth = await apiJson('/api/auth/status');
      state.googleOAuthConfigured = Boolean(auth.google_oauth_configured);
      state.redirectUri = auth.redirect_uri || '';
      state.accessVerified = Boolean(auth.access_verified);
      state.isAdmin = Boolean(auth.is_admin);

      if (auth.authenticated && auth.user) {
        if (!state.accessVerified) {
          showAccessGate(auth.user);
        } else {
          hideAccessGate();
          renderQuotaPill(auth.quota);
          await enterStudioWorkspace(auth.user);
          if (auth.needs_google_reauth) {
            setStatusLog($('promptStatusLog'), 'Your Google session expired — click to reconnect in 1 click.', 'error');
          }
        }
      } else {
        hideAccessGate();
        showHomeAuthView();
      }
    } catch (err) {
      $('homeAuthError').textContent = err.message;
      $('homeAuthError').classList.remove('hidden');
      hideAccessGate();
      showHomeAuthView();
    }
  }

  function enforceAccessGateState() {
    if (!state.user || state.accessVerified) return;
    const studio = $('studioView');
    if (studio) {
      if (!studio.classList.contains('hidden')) studio.classList.add('hidden');
      if (studio.childElementCount > 0) studio.innerHTML = '';
    }
    const home = $('homeAuthView');
    if (home && !home.classList.contains('hidden')) home.classList.add('hidden');

    const modal = $('accessGateModal');
    if (!modal) {
      // Anti-tamper recovery if Inspect Element deletes #accessGateModal
      window.location.reload();
      return;
    }
    if (modal.classList.contains('hidden')) modal.classList.remove('hidden');
    if (modal.style.display !== 'flex') modal.style.display = 'flex';
    if (modal.style.visibility !== 'visible') modal.style.visibility = 'visible';
    if (modal.style.opacity !== '1') modal.style.opacity = '1';
    if (modal.style.pointerEvents !== 'auto') modal.style.pointerEvents = 'auto';
  }

  function startAccessGateWatchdog() {
    stopAccessGateWatchdog();
    enforceAccessGateState();
    gateWatchdogId = setInterval(enforceAccessGateState, 500);
    if (typeof MutationObserver !== 'undefined') {
      gateObserver = new MutationObserver(() => enforceAccessGateState());
      gateObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'hidden']
      });
    }
  }

  function stopAccessGateWatchdog() {
    if (gateObserver) {
      gateObserver.disconnect();
      gateObserver = null;
    }
    if (gateWatchdogId) {
      clearInterval(gateWatchdogId);
      gateWatchdogId = null;
    }
  }

  function showAccessGate(user) {
    state.user = user;
    state.accessVerified = false;
    $('homeAuthView').classList.add('hidden');
    $('studioView').classList.add('hidden');
    if ($('accessGateError')) {
      $('accessGateError').textContent = '';
      $('accessGateError').classList.add('hidden');
    }
    const modal = $('accessGateModal');
    if (modal) {
      modal.classList.remove('hidden');
      modal.style.display = 'flex';
    }
    startAccessGateWatchdog();
    setTimeout(() => {
      if ($('accessGateName')) $('accessGateName').focus();
    }, 50);
  }

  function hideAccessGate() {
    stopAccessGateWatchdog();
    const modal = $('accessGateModal');
    if (modal) {
      modal.classList.add('hidden');
      modal.style.display = '';
    }
  }

  function renderQuotaPill(quota) {
    const pill = $('userQuotaPill');
    if (!pill || !quota) return;
    const rem = Number(quota.remaining_today ?? 10);
    const lim = Number(quota.daily_limit ?? 10);
    const days = Number(quota.days_left ?? 30);
    pill.textContent = `⚡ ${rem}/${lim} today • ${days}d left`;
    pill.classList.toggle('low', rem <= 2 || days <= 3);
    pill.classList.remove('hidden');
  }

  function showHomeAuthView() {
    state.user = null;
    state.accessVerified = false;
    state.isAdmin = false;
    hideAccessGate();
    $('homeAuthView').classList.remove('hidden');
    $('studioView').classList.add('hidden');
  }

  async function enterStudioWorkspace(user) {
    if (!state.accessVerified) {
      showAccessGate(user);
      return;
    }
    state.user = user;
    hideAccessGate();
    $('homeAuthView').classList.add('hidden');
    $('studioView').classList.remove('hidden');

    if ($('userDisplayName')) $('userDisplayName').textContent = user.name || 'Google User';
    $('userDisplayEmail').textContent = user.email || user.name || 'Google Account';
    const avatarEl = $('userAvatar');
    const fallbackLetter = (user.name || user.email || 'M').trim().charAt(0).toUpperCase();
    avatarEl.innerHTML = '';
    if (user.picture) {
      const img = document.createElement('img');
      img.src = user.picture;
      img.alt = 'Avatar';
      img.referrerPolicy = 'no-referrer';
      img.onerror = () => { avatarEl.textContent = fallbackLetter; };
      avatarEl.appendChild(img);
    } else {
      avatarEl.textContent = fallbackLetter;
    }

    restorePromptDraft();
    ['storyTextInput', 'storyPromptInput'].forEach((tid) => {
      const el = $(tid);
      if (el) {
        if (!el.dataset.boundResize) {
          el.dataset.boundResize = '1';
          el.addEventListener('input', () => {
            savePromptDraft();
            autoResizePrompt();
          });
        }
      }
    });
    autoResizePrompt();
    await Promise.all([loadModelCatalog(), loadRunsHistory()]);
  }

  async function submitAccessGate() {
    const name = ($('accessGateName') ? $('accessGateName').value : '').trim();
    const code = ($('accessGateCode') ? $('accessGateCode').value : '').trim().toUpperCase();
    const errEl = $('accessGateError');
    if (!name || !code) {
      if (errEl) {
        errEl.textContent = 'Please enter both your Name and Unique ID.';
        errEl.classList.remove('hidden');
      }
      return;
    }
    const btn = $('accessGateSubmitBtn');
    if (btn) btn.disabled = true;
    if (errEl) errEl.classList.add('hidden');
    try {
      const res = await apiJson('/api/access/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, code })
      });
      if (res.access_verified) {
        window.location.reload();
      }
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message || 'Verification failed.';
        errEl.classList.remove('hidden');
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  if ($('accessGateSubmitBtn')) {
    $('accessGateSubmitBtn').onclick = submitAccessGate;
  }
  ['accessGateName', 'accessGateCode'].forEach((id) => {
    const el = $(id);
    if (el) {
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submitAccessGate();
        }
      });
    }
  });
  if ($('accessGateLogoutBtn')) {
    $('accessGateLogoutBtn').onclick = async () => {
      await apiJson('/api/auth/logout', { method: 'POST' }).catch(() => {});
      showHomeAuthView();
    };
  }

  $('userAvatarBtn').onclick = e => {
    e.stopPropagation();
    $('userDropdown').classList.toggle('hidden');
  };
  document.addEventListener('click', e => {
    if ($('userDropdown') && !e.target.closest('.user-menu-wrap')) {
      $('userDropdown').classList.add('hidden');
    }
  });

  $('googleLoginBtn').onclick = () => {
    $('homeAuthError').classList.add('hidden');
    window.location.href = '/api/auth/google/login?redirect=1';
  };

  $('logoutBtn').onclick = async () => {
    $('userDropdown').classList.add('hidden');
    await apiJson('/api/auth/logout', { method: 'POST' }).catch(() => {});
    state.runs = [];
    state.activeRunId = null;
    state.attachedMediaRefs = [];
    state.accessVerified = false;
    state.isAdmin = false;
    renderRefMediaStrip();
    if ($('historySelect')) $('historySelect').innerHTML = '<option value="">History (0) ▾</option>';
    setPreviewToolbarEnabled(false);
    $('previewFrame').src = 'about:blank';
    $('previewFrame').classList.add('hidden');
    $('emptyPreviewState').classList.remove('hidden');
    showHomeAuthView();
  };

  // =========================================================================
  // 2. SINGLE UNIFIED MODEL DROPDOWN + OPTIONAL KEY MODAL
  // =========================================================================
  async function loadModelCatalog() {
    const data = await apiJson('/api/models/catalog');
    state.providers = data.providers || [];
    renderUnifiedModelDropdown();
    populateModalProviders();
  }

  function renderUnifiedModelDropdown() {
    const sel = $('unifiedModelSelect');
    const prevVal = sel.value || `${state.selectedProvider}::${state.selectedModel}`;
    sel.innerHTML = '';

    let matchedPrev = false;
    state.providers.forEach(p => {
      const grp = document.createElement('optgroup');
      const statusTxt = p.connected
        ? (p.source === 'local' ? 'Unlimited ✓' : (p.source === 'saved' ? 'Your Key ✓' : (p.source === 'google_oauth' ? 'Google OAuth ✓' : 'Server Pool ✓')))
        : 'Optional Key';
      grp.label = `${p.name} (${statusTxt})`;

      p.models.forEach(m => {
        const opt = document.createElement('option');
        opt.value = `${p.id}::${m}`;
        opt.textContent = `${p.connected ? '' : '🔒 '}${m}`;
        opt.title = `${p.badge}: ${m}`;
        if (opt.value === prevVal) matchedPrev = true;
        grp.appendChild(opt);
      });

      if (p.id === 'arena') {
        const cust = document.createElement('option');
        cust.value = 'arena::__custom__';
        cust.textContent = `${p.connected ? '✦ ' : '🔒 '}Arena.ai: Custom Model ID...`;
        if (cust.value === prevVal) matchedPrev = true;
        grp.appendChild(cust);
      }

      sel.appendChild(grp);
    });

    if (matchedPrev) {
      sel.value = prevVal;
    } else {
      const firstReady = state.providers.find(p => p.connected) || state.providers[0];
      if (firstReady) {
        sel.value = `${firstReady.id}::${firstReady.selected_model || firstReady.models[0]}`;
      }
    }
    syncSelectedModelState();
  }

  function syncSelectedModelState() {
    const val = $('unifiedModelSelect').value || 'gemini::gemini-3.5-flash';
    const [prov, mod] = val.split('::');
    state.selectedProvider = prov || 'gemini';
    state.selectedModel = mod || '';
    $('arenaCustomWrap').classList.toggle('hidden', !(prov === 'arena' && mod === '__custom__'));
  }

  $('unifiedModelSelect').onchange = syncSelectedModelState;

  function getActiveModelPayload() {
    const prov = state.selectedProvider;
    const mod = state.selectedModel === '__custom__'
      ? ($('arenaCustomModelInput').value.trim() || 'google/gemini-3.5-flash')
      : state.selectedModel;
    return { provider: prov, model: mod };
  }

  // Optional ⚙ Model Connection Modal
  function populateModalProviders() {
    const sel = $('modalProviderSelect');
    sel.innerHTML = '';
    state.providers.forEach(p => {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = `${p.name} (${p.connected ? 'Connected' : 'Not Connected'})`;
      sel.appendChild(opt);
    });
    sel.value = state.selectedProvider || 'gemini';
    syncModalProviderFields();
  }

  function syncModalProviderFields() {
    const pid = $('modalProviderSelect').value;
    const p = state.providers.find(x => x.id === pid);
    if (!p) return;

    $('modelModalTitle').textContent = `${p.name} Settings`;
    $('modelModalSub').textContent = p.id === 'zuppo_local'
      ? 'Built-in Zero-API Story Engine is always active and unlimited (no API key needed).'
      : 'Your private API key stays saved permanently to your account and is NEVER auto-removed unless you manually click Remove Key below.';

    $('modalBaseUrlWrap').classList.toggle('hidden', !p.supports_custom_base_url);
    $('modalBaseUrlInput').value = p.base_url || p.default_base_url || '';
    $('modalKeyHint').textContent = p.key_hint ? `(${p.key_hint})` : '';
    $('modalApiKeyInput').value = '';
    $('modalApiKeyInput').disabled = p.id === 'zuppo_local';
    $('modalConnectBtn').disabled = p.id === 'zuppo_local';
    $('modalApiKeyInput').placeholder = p.key_placeholder || 'Paste API key...';
    $('modalDisconnectBtn').classList.toggle('hidden', !(p.connected && p.source === 'saved'));
    $('modalModelStatus').classList.add('hidden');
  }

  $('openModelSettingsBtn').onclick = () => {
    $('userDropdown').classList.add('hidden');
    populateModalProviders();
    $('modelKeyModal').classList.remove('hidden');
  };
  $('closeModelModalBtn').onclick = () => $('modelKeyModal').classList.add('hidden');
  $('modalProviderSelect').onchange = syncModalProviderFields;

  $('modalConnectBtn').onclick = async () => {
    const pid = $('modalProviderSelect').value;
    const api_key = $('modalApiKeyInput').value.trim();
    const base_url = $('modalBaseUrlInput').value.trim();
    const p = state.providers.find(x => x.id === pid);
    const model = pid === state.selectedProvider ? getActiveModelPayload().model : (p?.models[0] || '');

    $('modalConnectBtn').disabled = true;
    setStatusLog($('modalModelStatus'), `Verifying ${p?.name || pid}...`);
    try {
      const res = await apiJson('/api/models/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: pid, model, api_key: api_key || null, base_url: base_url || null })
      });
      setStatusLog($('modalModelStatus'), `✓ ${res.message}`, 'ok');
      await loadModelCatalog();
      syncModalProviderFields();
    } catch (err) {
      setStatusLog($('modalModelStatus'), `Error: ${err.message}`, 'error');
    } finally {
      $('modalConnectBtn').disabled = false;
    }
  };

  $('modalDisconnectBtn').textContent = 'Remove Key';
  $('modalDisconnectBtn').onclick = async () => {
    const pid = $('modalProviderSelect').value;
    if (!confirm(`Manually remove your saved ${pid.toUpperCase()} API key?`)) return;
    await apiJson('/api/models/disconnect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: pid })
    });
    await loadModelCatalog();
    syncModalProviderFields();
    setStatusLog($('modalModelStatus'), 'Saved key removed manually.', '');
  };

  // =========================================================================
  // 2B. COLLAPSIBLE & RESIZABLE LEFT PROMPT SIDEBAR
  // =========================================================================
  function togglePromptSidebar(forceOpen = null) {
    const sb = $('leftPromptSidebar');
    const rz = $('leftResizer');
    if (!sb) return;
    const willCollapse = forceOpen !== null ? !forceOpen : !sb.classList.contains('collapsed');
    sb.classList.toggle('collapsed', willCollapse);
    if (rz) rz.classList.toggle('hidden', willCollapse);
    if (!willCollapse) {
      requestAnimationFrame(() => autoResizePrompt());
    }
  }

  if ($('togglePromptSidebarBtn')) {
    $('togglePromptSidebarBtn').onclick = () => togglePromptSidebar();
  }
  if ($('railNewPromptBtn')) {
    $('railNewPromptBtn').onclick = () => {
      togglePromptSidebar(true);
      if ($('storyTextInput')) $('storyTextInput').focus();
      else if ($('storyPromptInput')) $('storyPromptInput').focus();
    };
  }
  if ($('closePromptSidebarBtn')) {
    $('closePromptSidebarBtn').onclick = () => togglePromptSidebar(false);
  }

  if ($('leftResizer') && $('leftPromptSidebar')) {
    const rz = $('leftResizer');
    const sb = $('leftPromptSidebar');
    rz.addEventListener('mousedown', e => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = sb.getBoundingClientRect().width;
      rz.classList.add('dragging');
      const frame = $('previewFrame');
      if (frame) frame.style.pointerEvents = 'none';

      const onMove = mv => {
        const nextW = Math.max(280, Math.min(520, Math.round(startW + (mv.clientX - startX))));
        sb.style.width = `${nextW}px`;
      };
      const onUp = () => {
        rz.classList.remove('dragging');
        if (frame) frame.style.pointerEvents = '';
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }

  // =========================================================================
  // 2C. REFERENCE VIDEO / IMAGE / SCREENSHOT ATTACHMENT (FOR EXACT CLONING)
  // =========================================================================
  function renderRefMediaStrip() {
    const strip = $('refMediaStrip');
    if (!strip) return;
    strip.innerHTML = '';
    if (!state.attachedMediaRefs.length) {
      strip.classList.add('hidden');
      return;
    }
    strip.classList.remove('hidden');
    state.attachedMediaRefs.forEach((item, idx) => {
      const chip = document.createElement('div');
      chip.className = 'ref-chip';
      chip.title = item.name;
      if (item.thumbUrl) {
        const img = document.createElement('img');
        img.src = item.thumbUrl;
        img.alt = item.name;
        chip.appendChild(img);
      } else {
        const ico = document.createElement('span');
        ico.textContent = item.kind === 'video' ? '🎞' : '🖼';
        chip.appendChild(ico);
      }
      const nm = document.createElement('span');
      nm.className = 'ref-chip-name';
      nm.textContent = item.name;
      nm.title = item.name;
      chip.appendChild(nm);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'ref-chip-del';
      del.textContent = '×';
      del.title = 'Remove';
      del.onclick = () => {
        if (item.thumbUrl) URL.revokeObjectURL(item.thumbUrl);
        state.attachedMediaRefs.splice(idx, 1);
        renderRefMediaStrip();
      };
      chip.appendChild(del);
      strip.appendChild(chip);
    });
  }

  async function addReferenceFiles(fileList) {
    const files = Array.from(fileList || []).filter(f => f && (f.type.startsWith('image/') || f.type.startsWith('video/')));
    if (!files.length) return;
    for (const file of files) {
      if (state.attachedMediaRefs.length >= 6) break;
      try {
        setStatusLog($('promptStatusLog'), `Uploading ${file.name || 'media'}...`);
        const fd = new FormData();
        fd.append('file', file, file.name || `screenshot_${Date.now()}.png`);
        const uploaded = await apiJson('/api/studio/references', { method: 'POST', body: fd });
        state.attachedMediaRefs.push({
          ref_id: uploaded.ref_id,
          kind: uploaded.kind,
          name: uploaded.display_name || file.name || 'media',
          thumbUrl: uploaded.kind === 'image' ? URL.createObjectURL(file) : ''
        });
        renderRefMediaStrip();
        setStatusLog($('promptStatusLog'), `✓ Attached: ${uploaded.display_name} — ab clone prompt likhkar → dabayein!`, 'ok', 3500);
      } catch (err) {
        setStatusLog($('promptStatusLog'), `Attach Error: ${err.message}`, 'error');
      }
    }
  }

  if ($('attachRefMediaBtn') && $('attachRefMediaInput')) {
    $('attachRefMediaBtn').onclick = () => $('attachRefMediaInput').click();
    $('attachRefMediaInput').onchange = e => {
      addReferenceFiles(e.target.files);
      e.target.value = '';
    };
  }

  // Paste screenshot directly into Story or Prompt textarea
  ['storyTextInput', 'storyPromptInput'].forEach(tid => {
    const el = $(tid);
    if (!el) return;
    el.addEventListener('paste', e => {
      const items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      const files = [];
      for (const it of items) {
        if (it.kind === 'file' && (it.type.startsWith('image/') || it.type.startsWith('video/'))) {
          const f = it.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length) addReferenceFiles(files);
    });
  });

  if ($('composerDropZone')) {
    const dz = $('composerDropZone');
    dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('drag-over'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('drag-over'));
    dz.addEventListener('drop', e => {
      e.preventDefault();
      dz.classList.remove('drag-over');
      if (e.dataTransfer && e.dataTransfer.files) addReferenceFiles(e.dataTransfer.files);
    });
  }

  // =========================================================================
  // 3. STORY PROMPT -> VIDEO GENERATION & HIDDEN ENGINE EXECUTION
  // =========================================================================
  $('samplePromptSelect').onchange = () => {
    const key = $('samplePromptSelect').value;
    if (key && SAMPLE_PROMPTS[key]) {
      if ($('storyTextInput')) $('storyTextInput').value = SAMPLE_PROMPTS[key];
      else $('storyPromptInput').value = SAMPLE_PROMPTS[key];
      savePromptDraft();
      autoResizePrompt();
    }
    $('samplePromptSelect').value = '';
  };

  $('historySelect').onchange = async () => {
    const rid = $('historySelect').value;
    if (!rid) return;
    const found = state.runs.find(r => r.run_id === rid);
    if (found) loadPreviewRun(found);
    try {
      const bp = await apiJson(`/api/studio/runs/${rid}/blueprint`);
      if (bp && bp.run_id) {
        state.activeRunId = bp.run_id;
        state.hasActiveVideo = true;
        state.canUndo = Boolean(bp.can_undo);
        state.canRedo = Boolean(bp.can_redo);
        updateDetectedVideoCharacters(bp.story_meta);
        updateHistoryButtonsUI();
      }
    } catch {}
  };

  // =========================================================================
  // 2D. SELECT CHARACTER PICKER (BUILT-IN/VIDEO + USER CUSTOM CHARACTERS)
  // =========================================================================
  const BUILTIN_CHARACTER_PRESETS = [
    { id: 'detective_dimag', name: 'Detective Dimag', species: 'human', palette: { skin: '#e8ad78', top: '#475569', bottom: '#1e293b', hair: '#1a1412' }, traits: ['hat', 'glasses', 'tie'] },
    { id: 'thakur_sahab', name: 'Thakur Sahab', species: 'human', palette: { skin: '#e5a773', top: '#f8fafc', bottom: '#1e293b', hair: '#cbd5e1' }, traits: ['turban', 'moustache'] },
    { id: 'mali', name: 'Mali (Gardener)', species: 'human', palette: { skin: '#d89b66', top: '#15803d', bottom: '#334155', hair: '#1a1412' }, traits: ['hat', 'apron'] },
    { id: 'dhobi', name: 'Dhobi (Ironer)', species: 'human', palette: { skin: '#e2a36e', top: '#facc15', bottom: '#475569', hair: '#1a1412' }, traits: ['moustache', 'headband'] },
    { id: 'chowkidar', name: 'Chowkidar (Guard)', species: 'human', palette: { skin: '#d4945e', top: '#92400e', bottom: '#1e293b', hair: '#334155' }, traits: ['hat', 'moustache'] },
    { id: 'pappu', name: 'Pappu', species: 'human', palette: { skin: '#e5a773', top: '#1f8a70', bottom: '#2b303a', hair: '#1a1412' }, traits: ['tie'] },
    { id: 'motu', name: 'Motu Halwai', species: 'human', palette: { skin: '#f2b880', top: '#facc15', bottom: '#334155', hair: '#1a1412' }, traits: ['apron', 'moustache'] },
    { id: 'inspector', name: 'Inspector', species: 'human', palette: { skin: '#e2a36e', top: '#b45309', bottom: '#78350f', hair: '#1a1412' }, traits: ['hat', 'moustache'] },
    { id: 'girlfriend', name: 'Girlfriend', species: 'human', palette: { skin: '#f4be86', top: '#f472b6', bottom: '#2b2b30', hair: '#1a1412' }, traits: ['bun', 'glasses'] },
    { id: 'bandar', name: 'Bandar (Monkey)', species: 'monkey', palette: { skin: '#f1c294', fur: '#8c5327', belly: '#f1c294', top: '#8c5327', bottom: '#633716', hair: '#633716' }, traits: ['curved_tail', 'round_ears'] }
  ];

  const ROLE_OPTIONS = ['Auto-assign', 'Hero', 'Boss', 'Detective', 'Suspect 1', 'Suspect 2', 'Suspect 3'];

  function _openCharsIdb() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('no-idb'));
      const req = window.indexedDB.open('zuppo_custom_chars_v1', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('chars')) db.createObjectStore('chars');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function loadCustomCharacters() {
    try {
      const raw = localStorage.getItem('zuppo_custom_characters_v1');
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) state.customCharacters = arr;
      }
    } catch {}
    _openCharsIdb().then(db => {
      const tx = db.transaction('chars', 'readonly');
      const r = tx.objectStore('chars').get('library');
      r.onsuccess = () => {
        if (Array.isArray(r.result) && r.result.length && !state.customCharacters.length) {
          state.customCharacters = r.result;
          renderCharacterModalGrids();
        }
      };
    }).catch(() => {});
  }

  function saveCustomCharacters() {
    try { localStorage.setItem('zuppo_custom_characters_v1', JSON.stringify(state.customCharacters)); } catch {}
    _openCharsIdb().then(db => {
      const tx = db.transaction('chars', 'readwrite');
      tx.objectStore('chars').put(state.customCharacters, 'library');
    }).catch(() => {});
  }

  function drawMiniCharAvatar(canvas, ch) {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    const pal = ch.palette || {};
    const sp = String(ch.species || 'human').toLowerCase();
    const traits = Array.isArray(ch.traits) ? ch.traits : [];
    const skin = pal.skin || pal.belly || '#e5a773';
    const top = pal.fur || pal.top || '#2563eb';
    const bot = pal.bottom || '#1e293b';
    const hair = pal.hair || '#1a1412';
    const cx = W * 0.5, baseY = H - 10;

    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#090d16';
    ctx.lineWidth = 2;

    if (sp === 'bird') {
      ctx.fillStyle = top;
      ctx.beginPath(); ctx.ellipse(cx, H * 0.55, 20, 14, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.arc(cx + 12, H * 0.42, 10, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#facc15';
      ctx.beginPath(); ctx.moveTo(cx + 21, H * 0.40); ctx.lineTo(cx + 30, H * 0.44); ctx.lineTo(cx + 21, H * 0.48); ctx.closePath(); ctx.fill();
      return;
    }

    if (sp === 'ghost') {
      ctx.fillStyle = top === '#2563eb' ? '#e2e8f0' : top;
      ctx.beginPath();
      ctx.arc(cx, H * 0.42, 22, Math.PI, 0);
      ctx.lineTo(cx + 22, H * 0.78);
      ctx.lineTo(cx + 10, H * 0.72);
      ctx.lineTo(cx, H * 0.78);
      ctx.lineTo(cx - 10, H * 0.72);
      ctx.lineTo(cx - 22, H * 0.78);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#090d16';
      ctx.beginPath(); ctx.arc(cx - 7, H * 0.42, 3, 0, Math.PI * 2); ctx.arc(cx + 7, H * 0.42, 3, 0, Math.PI * 2); ctx.fill();
      return;
    }

    if (sp === 'monkey') {
      // Curled tail
      ctx.strokeStyle = top; ctx.lineWidth = 4; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(cx - 14, baseY - 22); ctx.bezierCurveTo(cx - 36, baseY - 28, cx - 34, baseY - 58, cx - 22, baseY - 64); ctx.stroke();
    }

    // Legs & body
    ctx.strokeStyle = '#090d16'; ctx.lineWidth = 2;
    ctx.fillStyle = bot;
    ctx.fillRect(cx - 10, baseY - 26, 8, 22);
    ctx.fillRect(cx + 2, baseY - 26, 8, 22);
    ctx.fillStyle = top;
    ctx.beginPath(); ctx.roundRect(cx - 16, baseY - 64, 32, 40, 12); ctx.fill(); ctx.stroke();
    if (sp !== 'human') {
      ctx.fillStyle = skin;
      ctx.beginPath(); ctx.ellipse(cx, baseY - 44, 9, 13, 0, 0, Math.PI * 2); ctx.fill();
    }
    if (traits.includes('apron')) {
      ctx.fillStyle = '#f8fafc'; ctx.fillRect(cx - 11, baseY - 52, 22, 24);
    }
    if (traits.includes('tie')) {
      ctx.fillStyle = '#dc2626';
      ctx.beginPath(); ctx.moveTo(cx - 3, baseY - 62); ctx.lineTo(cx + 3, baseY - 62); ctx.lineTo(cx, baseY - 42); ctx.closePath(); ctx.fill();
    }
    if (traits.includes('saree')) {
      ctx.fillStyle = '#facc15';
      ctx.beginPath(); ctx.moveTo(cx - 14, baseY - 60); ctx.lineTo(cx + 15, baseY - 30); ctx.lineTo(cx + 8, baseY - 26); ctx.lineTo(cx - 15, baseY - 52); ctx.closePath(); ctx.fill();
    }

    // Head
    const hy = baseY - 82;
    if (sp === 'monkey' || sp === 'lion' || sp === 'dog') {
      ctx.fillStyle = top;
      ctx.beginPath(); ctx.arc(cx - 18, hy - 2, 6, 0, Math.PI * 2); ctx.arc(cx + 18, hy - 2, 6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    ctx.fillStyle = sp === 'human' ? skin : top;
    ctx.beginPath(); ctx.arc(cx, hy, 18, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    if (sp === 'human') {
      ctx.fillStyle = hair;
      ctx.beginPath(); ctx.ellipse(cx, hy - 13, 18, 8, 0, 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.fillStyle = skin;
      ctx.beginPath(); ctx.ellipse(cx, hy + 5, 11, 8, 0, 0, Math.PI * 2); ctx.fill();
    }
    if (traits.includes('turban')) {
      ctx.fillStyle = '#f59e0b';
      ctx.beginPath(); ctx.ellipse(cx, hy - 16, 20, 10, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    } else if (traits.includes('hat')) {
      ctx.fillStyle = '#78350f';
      ctx.fillRect(cx - 21, hy - 16, 42, 4);
      ctx.fillRect(cx - 12, hy - 28, 24, 12);
    }
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(cx - 5, hy - 2, 3.5, 0, Math.PI * 2); ctx.arc(cx + 5, hy - 2, 3.5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#090d16';
    ctx.beginPath(); ctx.arc(cx - 5, hy - 2, 1.7, 0, Math.PI * 2); ctx.arc(cx + 5, hy - 2, 1.7, 0, Math.PI * 2); ctx.fill();
    if (traits.includes('glasses')) {
      ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(cx - 5, hy - 2, 5, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(cx + 5, hy - 2, 5, 0, Math.PI * 2); ctx.stroke();
    }
    if (traits.includes('moustache')) {
      ctx.fillStyle = '#18181b';
      ctx.beginPath(); ctx.ellipse(cx - 4, hy + 4, 5, 2, -0.2, 0, Math.PI * 2); ctx.ellipse(cx + 4, hy + 4, 5, 2, 0.2, 0, Math.PI * 2); ctx.fill();
    }
  }

  function updateDetectedVideoCharacters(storyMeta) {
    const charsObj = (storyMeta && storyMeta.characters) || {};
    state.videoCharacters = Object.values(charsObj).map(c => ({
      id: c.id,
      name: c.name || c.id,
      species: c.species || 'human',
      palette: c.palette || {},
      traits: Array.isArray(c.traits) ? c.traits : []
    }));
  }

  function renderSelectedCharacterChips() {
    const chipsWrap = $('selectedCharChips');
    const pill = $('charCountPill');
    if (pill) {
      pill.textContent = state.selectedCharacters.length ? `${state.selectedCharacters.length} Locked` : 'Auto';
    }
    if ($('charSelectionSummary')) {
      $('charSelectionSummary').textContent = `${state.selectedCharacters.length} character(s) locked`;
    }
    if (!chipsWrap) return;
    chipsWrap.innerHTML = '';
    if (!state.selectedCharacters.length) {
      chipsWrap.classList.add('hidden');
      return;
    }
    chipsWrap.classList.remove('hidden');
    state.selectedCharacters.forEach((sc, idx) => {
      const chip = document.createElement('span');
      chip.className = 'sel-char-chip';
      const dot = document.createElement('span');
      dot.className = 'sel-char-dot';
      dot.style.background = (sc.palette && (sc.palette.fur || sc.palette.top)) || '#38bdf8';
      const lbl = document.createElement('span');
      const roleTag = sc.role && sc.role !== 'Auto-assign' ? ` (${sc.role})` : '';
      lbl.textContent = `${sc.name}${roleTag}`;
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'sel-char-x';
      x.textContent = '×';
      x.onclick = () => {
        state.selectedCharacters.splice(idx, 1);
        renderSelectedCharacterChips();
        renderCharacterModalGrids();
      };
      chip.append(dot, lbl, x);
      chipsWrap.appendChild(chip);
    });
  }

  function toggleCharacterSelection(charObj) {
    const idx = state.selectedCharacters.findIndex(x => x.id === charObj.id);
    if (idx >= 0) {
      state.selectedCharacters.splice(idx, 1);
    } else {
      state.selectedCharacters.push({
        id: charObj.id,
        name: charObj.name,
        species: charObj.species || 'human',
        palette: { ...(charObj.palette || {}) },
        traits: [...(charObj.traits || [])],
        role: 'Auto-assign'
      });
    }
    renderSelectedCharacterChips();
    renderCharacterModalGrids();
  }

  function makeCharCardElement(ch, isCustom = false) {
    const selItem = state.selectedCharacters.find(x => x.id === ch.id);
    const card = document.createElement('div');
    card.className = `char-card${selItem ? ' selected' : ''}`;
    const cv = document.createElement('canvas');
    cv.width = 74; cv.height = 84;
    cv.style.borderRadius = '8px';
    drawMiniCharAvatar(cv, ch);
    const nm = document.createElement('div');
    nm.className = 'char-card-name';
    nm.textContent = ch.name;
    const meta = document.createElement('div');
    meta.className = 'char-card-meta';
    meta.textContent = `${ch.species || 'human'}${ch.traits && ch.traits.length ? ' • ' + ch.traits.slice(0, 2).join(', ') : ''}`;

    card.append(cv, nm, meta);
    card.onclick = e => {
      if (e.target.closest('select') || e.target.closest('button')) return;
      toggleCharacterSelection(ch);
    };

    if (selItem) {
      const rSel = document.createElement('select');
      rSel.className = 'char-role-sel';
      ROLE_OPTIONS.forEach(r => {
        const o = document.createElement('option');
        o.value = r; o.textContent = r;
        if (selItem.role === r) o.selected = true;
        rSel.appendChild(o);
      });
      rSel.onchange = ev => {
        selItem.role = ev.target.value;
        renderSelectedCharacterChips();
      };
      card.appendChild(rSel);
    }

    if (isCustom) {
      const acts = document.createElement('div');
      acts.className = 'char-custom-actions';
      const ed = document.createElement('button');
      ed.type = 'button'; ed.className = 'char-mini-act'; ed.textContent = 'Edit';
      ed.onclick = ev => { ev.stopPropagation(); openCustomCharBuilder(ch); };
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'char-mini-act del'; del.textContent = 'Delete';
      del.onclick = ev => {
        ev.stopPropagation();
        state.customCharacters = state.customCharacters.filter(c => c.id !== ch.id);
        state.selectedCharacters = state.selectedCharacters.filter(c => c.id !== ch.id);
        saveCustomCharacters();
        renderSelectedCharacterChips();
        renderCharacterModalGrids();
      };
      acts.append(ed, del);
      card.appendChild(acts);
    }
    return card;
  }

  function renderCharacterModalGrids() {
    const vWrap = $('charVideoDetectedWrap');
    const vGrid = $('charVideoGrid');
    if (vWrap && vGrid) {
      vGrid.innerHTML = '';
      if (state.videoCharacters.length) {
        vWrap.classList.remove('hidden');
        state.videoCharacters.forEach(ch => vGrid.appendChild(makeCharCardElement(ch, false)));
      } else {
        vWrap.classList.add('hidden');
      }
    }
    if ($('charBuiltinGrid')) {
      $('charBuiltinGrid').innerHTML = '';
      BUILTIN_CHARACTER_PRESETS.forEach(ch => $('charBuiltinGrid').appendChild(makeCharCardElement(ch, false)));
    }
    if ($('charCustomGrid')) {
      const cg = $('charCustomGrid');
      cg.innerHTML = '';
      if (!state.customCharacters.length) {
        cg.innerHTML = '<div style="grid-column:1/-1; color:#94a3b8; font-size:11.5px; padding:10px 0;">No custom characters yet — click "+ Create Character" above to build your own cast!</div>';
      } else {
        state.customCharacters.forEach(ch => cg.appendChild(makeCharCardElement(ch, true)));
      }
    }
    renderSelectedCharacterChips();
  }

  function readBuilderCharacter() {
    const name = ($('cbNameInput')?.value || '').trim() || 'Custom Hero';
    const species = $('cbSpeciesSel')?.value || 'human';
    const skin = $('cbSkinColor')?.value || '#e5a773';
    const top = $('cbTopColor')?.value || '#2563eb';
    const bottom = $('cbBottomColor')?.value || '#1e293b';
    const hair = $('cbHairColor')?.value || '#1a1412';
    const traits = Array.from(document.querySelectorAll('#cbTraitsWrap input:checked')).map(i => i.value);
    return {
      id: state.editingCustomCharId || ('cust_' + name.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 18) + '_' + Date.now().toString(36).slice(-3)),
      name,
      species,
      palette: { skin, skinShade: skin, top, topShade: top, bottom, hair, fur: top, belly: skin, outline: '#14100c' },
      traits
    };
  }

  function updateBuilderPreview() {
    drawMiniCharAvatar($('charBuilderPreview'), readBuilderCharacter());
  }

  function openCustomCharBuilder(existing = null) {
    state.editingCustomCharId = existing ? existing.id : null;
    if ($('charBuilderTitle')) $('charBuilderTitle').textContent = existing ? `Edit "${existing.name}"` : 'Create Custom Character';
    if ($('cbNameInput')) $('cbNameInput').value = existing ? existing.name : '';
    if ($('cbSpeciesSel')) $('cbSpeciesSel').value = existing ? (existing.species || 'human') : 'human';
    const pal = (existing && existing.palette) || {};
    if ($('cbSkinColor')) $('cbSkinColor').value = pal.skin || '#e5a773';
    if ($('cbTopColor')) $('cbTopColor').value = pal.top || pal.fur || '#2563eb';
    if ($('cbBottomColor')) $('cbBottomColor').value = pal.bottom || '#1e293b';
    if ($('cbHairColor')) $('cbHairColor').value = pal.hair || '#1a1412';
    const tSet = new Set((existing && existing.traits) || []);
    document.querySelectorAll('#cbTraitsWrap input[type="checkbox"]').forEach(chk => {
      chk.checked = tSet.has(chk.value);
    });
    $('charBuilderCard')?.classList.remove('hidden');
    updateBuilderPreview();
  }

  if ($('openCharPickerBtn')) {
    $('openCharPickerBtn').onclick = () => {
      renderCharacterModalGrids();
      $('characterPickerModal')?.classList.remove('hidden');
    };
  }
  if ($('closeCharPickerBtn')) $('closeCharPickerBtn').onclick = () => $('characterPickerModal')?.classList.add('hidden');
  if ($('doneCharPickerBtn')) $('doneCharPickerBtn').onclick = () => $('characterPickerModal')?.classList.add('hidden');
  if ($('clearCharSelectionBtn')) {
    $('clearCharSelectionBtn').onclick = () => {
      state.selectedCharacters = [];
      renderCharacterModalGrids();
    };
  }
  document.querySelectorAll('.char-tab-btn').forEach(btn => {
    btn.onclick = () => {
      const t = btn.dataset.chartab;
      document.querySelectorAll('.char-tab-btn').forEach(b => b.classList.toggle('active', b === btn));
      $('charPaneBuiltin')?.classList.toggle('hidden', t !== 'builtin');
      $('charPaneCustom')?.classList.toggle('hidden', t !== 'custom');
    };
  });
  if ($('openNewCustomCharBtn')) $('openNewCustomCharBtn').onclick = () => openCustomCharBuilder(null);
  if ($('cancelCharBuilderBtn')) $('cancelCharBuilderBtn').onclick = () => $('charBuilderCard')?.classList.add('hidden');
  ['cbNameInput', 'cbSpeciesSel', 'cbSkinColor', 'cbTopColor', 'cbBottomColor', 'cbHairColor'].forEach(id => {
    if ($(id)) $(id).addEventListener('input', updateBuilderPreview);
    if ($(id)) $(id).addEventListener('change', updateBuilderPreview);
  });
  document.querySelectorAll('#cbTraitsWrap input').forEach(chk => chk.addEventListener('change', updateBuilderPreview));
  if ($('saveCustomCharBtn')) {
    $('saveCustomCharBtn').onclick = () => {
      const built = readBuilderCharacter();
      const idx = state.customCharacters.findIndex(c => c.id === built.id);
      if (idx >= 0) state.customCharacters[idx] = built;
      else state.customCharacters.push(built);
      const selIdx = state.selectedCharacters.findIndex(c => c.id === built.id);
      if (selIdx >= 0) state.selectedCharacters[selIdx] = { ...built, role: state.selectedCharacters[selIdx].role };
      else state.selectedCharacters.push({ ...built, role: 'Auto-assign' });
      saveCustomCharacters();
      $('charBuilderCard')?.classList.add('hidden');
      renderCharacterModalGrids();
    };
  }
  loadCustomCharacters();
  renderSelectedCharacterChips();

  // =========================================================================
  // 2E. CENTERED ANIMATED % CIRCULAR PROGRESS LOADER
  // =========================================================================
  const RING_CIRC = 364.42;
  let progTimerId = null;
  let progCurrent = 0;
  let progTarget = 8;

  function _paintCircularRing(pct, subText) {
    const clamped = Math.max(0, Math.min(100, pct));
    if ($('genRingFill')) {
      $('genRingFill').style.strokeDashoffset = String(RING_CIRC * (1 - clamped / 100));
    }
    if ($('genRingPct')) $('genRingPct').textContent = `${Math.round(clamped)}%`;
    if (subText && $('genProgressSub')) $('genProgressSub').textContent = subText;
  }

  function startCircularProgressLoader(subText = 'Reading story & planning scenes...') {
    if (progTimerId) { clearInterval(progTimerId); progTimerId = null; }
    $('promptStatusLog')?.classList.add('hidden');
    const ov = $('genProgressOverlay');
    if (ov) {
      ov.classList.remove('hidden', 'fading-out');
    }
    if ($('genProgressTitle')) $('genProgressTitle').textContent = 'Generating...';
    progCurrent = 2;
    progTarget = 12;
    _paintCircularRing(progCurrent, subText);
    progTimerId = setInterval(() => {
      if (progCurrent < progTarget) {
        progCurrent = Math.min(progTarget, progCurrent + Math.max(0.35, (progTarget - progCurrent) * 0.14));
      } else if (progCurrent < 93) {
        progCurrent = Math.min(93, progCurrent + 0.18);
      }
      _paintCircularRing(progCurrent, null);
    }, 80);
  }

  function advanceCircularProgress(pct, subText) {
    progTarget = Math.max(progTarget, Math.min(95, Number(pct) || 0));
    if (progCurrent < progTarget) progCurrent = Math.max(progCurrent, progTarget - 4);
    _paintCircularRing(progCurrent, subText);
  }

  async function finishCircularProgressLoader(ok) {
    if (progTimerId) { clearInterval(progTimerId); progTimerId = null; }
    const ov = $('genProgressOverlay');
    if (!ov) return;
    if (ok) {
      _paintCircularRing(100, 'Finalizing preview...');
      await new Promise(r => setTimeout(r, 340));
      ov.classList.add('fading-out');
      await new Promise(r => setTimeout(r, 260));
    }
    ov.classList.add('hidden');
    ov.classList.remove('fading-out');
  }

  $('attachAudioBtn').onclick = () => $('attachAudioInput').click();
  $('attachAudioInput').onchange = e => {
    const f = e.target.files && e.target.files[0];
    if (f) {
      state.attachedAudioFile = f;
      $('attachAudioBtn').style.color = '#4ade80';
      $('attachAudioBtn').title = `Attached: ${f.name}`;
    }
  };

  function parseDurationInput(raw) {
    const txt = String(raw || '').trim().toLowerCase();
    if (!txt || txt === 'auto') return null;
    const minMatch = txt.match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes)$/);
    if (minMatch) {
      return Math.max(5, Math.min(60, Math.round(parseFloat(minMatch[1]) * 60 * 10) / 10));
    }
    const secMatch = txt.match(/^(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds)?$/);
    if (secMatch) {
      return Math.max(5, Math.min(60, Math.round(parseFloat(secMatch[1]) * 10) / 10));
    }
    return null;
  }

  async function runGeneration() {
    const story = ($('storyTextInput')?.value || '').trim();
    const prompt = ($('storyPromptInput')?.value || '').trim();
    if (state.mode === 'edit' && (!state.hasActiveVideo || !state.activeRunId)) {
      setStatusLog($('promptStatusLog'), 'Generate or load a video first before using Edit Current mode.', 'error');
      return;
    }
    if (state.mode === 'edit' && prompt.length < 3 && story.length < 3) {
      setStatusLog($('promptStatusLog'), 'Type your follow-up edit instruction (e.g., "Scene 2 ka background village kar do").', 'error');
      $('storyPromptInput')?.focus();
      return;
    }
    if (state.mode !== 'edit' && story.length < 4 && prompt.length < 4 && !state.attachedMediaRefs.length) {
      setStatusLog($('promptStatusLog'), 'Please paste your story or explain video instructions / attach reference media first.', 'error');
      ($('storyTextInput') || $('storyPromptInput')).focus();
      return;
    }

    const { provider, model } = getActiveModelPayload();
    const activeProv = state.providers.find(x => x.id === provider);
    const hasAnyCloudConnected = state.providers.some(x => x.connected && x.id !== 'zuppo_local');
    if (state.attachedMediaRefs.length && (!activeProv || !activeProv.connected) && !hasAnyCloudConnected) {
      setStatusLog(
        $('promptStatusLog'),
        'Vision model required for attached video/image — add an API key in Account -> API Keys or ask the admin to configure one.',
        'error'
      );
      return;
    }

    const parsedDur = parseDurationInput($('storyDurationInput').value);
    if (parsedDur === 60 && $('storyDurationInput').value.trim()) {
      const rawNum = parseFloat($('storyDurationInput').value);
      if (!Number.isNaN(rawNum) && rawNum > 60) {
        $('storyDurationInput').value = '1 min';
      }
    }
    const payload = {
      story,
      prompt,
      provider,
      model,
      lang: $('storyLangSelect').value,
      aspect_ratio: $('storyAspectSelect').value,
      target_duration: parsedDur,
      handle: $('storyHandleInput').value.trim() || '@zuppo.ai4',
      use_base_template: false,
      reference_ids: state.attachedMediaRefs.map(x => x.ref_id),
      selected_characters: state.selectedCharacters,
      mode: state.mode,
      active_run_id: state.mode === 'edit' ? state.activeRunId : null,
      selected_clip_id: state.selectedClipUid || '',
      playhead_sec: state.playheadSec || 0
    };

    $('generateVideoBtn').disabled = true;
    if (state.mode === 'new' || state.mode === 'clone') {
      state.selectedClipUid = '';
      state.playheadSec = 0;
      const frame = $('previewFrame');
      if (frame) {
        frame.src = 'about:blank';
        frame.classList.add('hidden');
      }
      if ($('emptyPreviewState')) $('emptyPreviewState').classList.add('hidden');
      setPreviewToolbarEnabled(false);
    }
    const initMsg = state.mode === 'edit'
      ? 'Inspecting scene & applying surgical edit...'
      : (state.mode === 'clone' ? 'Analyzing reference media & timeline...' : 'Reading story & planning scenes...');
    startCircularProgressLoader(initMsg);

    try {
      const streamResp = await fetch('/api/studio/generate/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!streamResp.ok) {
        const errTxt = await streamResp.text();
        let detail = errTxt;
        try { detail = JSON.parse(errTxt).detail || errTxt; } catch {}
        throw new Error(detail || `Request failed (${streamResp.status})`);
      }

      const reader = streamResp.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let res = null;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const ln of lines) {
          const clean = ln.trim();
          if (!clean) continue;
          let evt = null;
          try { evt = JSON.parse(clean); } catch { continue; }
          if (evt.error) {
            throw new Error(evt.detail || 'Generation failed.');
          }
          if (typeof evt.pct === 'number' && !evt.done) {
            advanceCircularProgress(evt.pct, evt.message || '');
          }
          if (evt.done && evt.result) {
            res = evt.result;
          }
        }
      }
      if (!res) throw new Error('Generation stream ended without a completed video.');

      if (state.attachedAudioFile) {
        advanceCircularProgress(97, 'Syncing attached audio...');
        const fd = new FormData();
        fd.append('file', state.attachedAudioFile);
        await apiJson(`/api/studio/runs/${res.run_id}/audio`, { method: 'POST', body: fd });
      }

      if (res.quota) renderQuotaPill(res.quota);
      state.activeRunId = res.run_id;
      state.hasActiveVideo = true;
      state.canUndo = Boolean(res.can_undo);
      state.canRedo = Boolean(res.can_redo);
      updateDetectedVideoCharacters(res.story_meta);
      updateHistoryButtonsUI();

      await finishCircularProgressLoader(true);
      loadPreviewRun(res);
      await loadRunsHistory();

      const usedTag = res.provider === 'zuppo_local' ? 'Smart Engine (Zero-API)' : `${res.provider}/${res.model}`;
      if (res.conflict_warning) {
        setStatusLog($('promptStatusLog'), `⚠ ${res.conflict_warning}`, 'warn', 7000);
      } else {
        setStatusLog(
          $('promptStatusLog'),
          `✓ Ready (${res.duration}s • ${res.clips_count} scenes via ${usedTag})`,
          'ok',
          4000
        );
      }
    } catch (err) {
      await finishCircularProgressLoader(false);
      if (!state.hasActiveVideo && $('emptyPreviewState')) {
        $('emptyPreviewState').classList.remove('hidden');
      }
      setStatusLog($('promptStatusLog'), `${err.message}`, 'error');
    } finally {
      $('generateVideoBtn').disabled = false;
    }
  }

  $('generateVideoBtn').onclick = () => runGeneration();

  ['storyTextInput', 'storyPromptInput'].forEach(tid => {
    const el = $(tid);
    if (el) {
      el.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          runGeneration();
        }
      });
    }
  });

  async function loadRunsHistory() {
    try {
      const data = await apiJson('/api/studio/runs');
      state.runs = data.runs || [];
      const sel = $('historySelect');
      sel.innerHTML = `<option value="">History (${state.runs.length}) ▾</option>`;
      state.runs.forEach(r => {
        const opt = document.createElement('option');
        opt.value = r.run_id;
        opt.textContent = `${r.title.slice(0, 28)} (${r.duration}s)`;
        if (r.run_id === state.activeRunId) opt.selected = true;
        sel.appendChild(opt);
      });
    } catch {}
  }

  // =========================================================================
  // 4. RIGHT PREVIEW PANEL, UNIFIED RIGHT POPUP & MP4 DOWNLOAD CONTROLS
  // =========================================================================
  if ($('studioActionsBtn') && $('studioActionsPopup')) {
    $('studioActionsBtn').onclick = e => {
      e.stopPropagation();
      $('studioActionsPopup').classList.toggle('hidden');
    };
    document.addEventListener('click', e => {
      if ($('studioActionsPopup') && !e.target.closest('#studioActionsWrap')) {
        $('studioActionsPopup').classList.add('hidden');
      }
    });
  }

  function closeActionsPopup() {
    if ($('studioActionsPopup')) $('studioActionsPopup').classList.add('hidden');
  }

  function setPreviewToolbarEnabled(enabled) {
    $('previewEditorBtn').disabled = !enabled;
    $('previewDownload1080Btn').disabled = !enabled;
    $('previewDownload4kBtn').disabled = !enabled;
    if ($('actionsPopupHint')) $('actionsPopupHint').classList.toggle('hidden', enabled);
    if (!enabled && $('studioActionsWrap')) {
      $('studioActionsWrap').style.setProperty('--editor-offset', '0px');
    }
  }

  function loadPreviewRun(run) {
    state.activeRunId = run.run_id;
    state.hasActiveVideo = true;
    if (typeof run.can_undo === 'boolean') state.canUndo = run.can_undo;
    if (typeof run.can_redo === 'boolean') state.canRedo = run.can_redo;
    updateHistoryButtonsUI();
    const ratio = run.aspect_ratio || $('storyAspectSelect').value || '9:16';
    $('storyAspectSelect').value = ratio;
    $('emptyPreviewState').classList.add('hidden');
    $('exportBar').classList.add('hidden');

    const frame = $('previewFrame');
    frame.classList.remove('hidden');
    frame.src = run.preview_url || `/preview/${run.run_id}`;
    setPreviewToolbarEnabled(true);
    if ($('historySelect')) $('historySelect').value = run.run_id;
  }

  function sendToPreview(msg) {
    const frame = $('previewFrame');
    if (frame && frame.contentWindow) {
      frame.contentWindow.postMessage(msg, '*');
    }
  }

  $('storyAspectSelect').onchange = () => {
    if (state.activeRunId) {
      sendToPreview({ type: 'SET_ASPECT', aspectRatio: $('storyAspectSelect').value });
    }
  };

  $('previewEditorBtn').onclick = () => {
    closeActionsPopup();
    sendToPreview({ type: 'TOGGLE_EDITOR' });
  };
  $('previewDownload1080Btn').onclick = () => {
    closeActionsPopup();
    $('exportBar').classList.remove('hidden');
    $('exportBarText').textContent = 'Starting 1080p MP4 export...';
    $('exportBarFill').style.width = '3%';
    sendToPreview({ type: 'EXPORT_MP4', quality: '1080p' });
  };
  $('previewDownload4kBtn').onclick = () => {
    closeActionsPopup();
    $('exportBar').classList.remove('hidden');
    $('exportBarText').textContent = 'Starting 4K MP4 export...';
    $('exportBarFill').style.width = '3%';
    sendToPreview({ type: 'EXPORT_MP4', quality: '4k' });
  };
  window.addEventListener('message', e => {
    const msg = e.data;
    if (!msg || msg.source !== 'zuppo-studio-preview') return;
    if (msg.type === 'READY' || msg.type === 'STUDIO_STATE') {
      if (msg.selectedClipUid) state.selectedClipUid = msg.selectedClipUid;
      if (typeof msg.elapsed === 'number') state.playheadSec = msg.elapsed;
    } else if (msg.type === 'SANDBOX_ERROR') {
      setStatusLog($('promptStatusLog'), `⚠ Sandbox Scene Render Warning: ${msg.message || 'Scene runtime error caught cleanly'}.`, 'warn');
    } else if (msg.type === 'EDITOR_STATE') {
      const off = msg.open ? Math.max(0, Number(msg.width) || 0) : 0;
      if ($('studioActionsWrap')) {
        $('studioActionsWrap').style.setProperty('--editor-offset', `${off}px`);
      }
    } else if (msg.type === 'ASPECT_CHANGED' && msg.aspectRatio) {
      $('storyAspectSelect').value = msg.aspectRatio;
    } else if (msg.type === 'EXPORT_PROGRESS') {
      $('exportBar').classList.remove('hidden');
      $('exportBarText').textContent = msg.text || `Encoding: ${msg.pct || 0}%`;
      $('exportBarFill').style.width = `${msg.pct || 0}%`;
    } else if (msg.type === 'EXPORT_DONE') {
      $('exportBar').classList.remove('hidden');
      $('exportBarText').textContent = `${msg.message || 'Download complete!'} (${msg.sizeMb || ''} MB .${msg.ext || 'mp4'})`;
      $('exportBarFill').style.width = '100%';
      setTimeout(() => $('exportBar').classList.add('hidden'), 5000);
    } else if (msg.type === 'EXPORT_ERROR') {
      $('exportBar').classList.remove('hidden');
      $('exportBarText').textContent = msg.message || 'Export failed';
      $('exportBarFill').style.width = '0%';
    }
  });

  // =========================================================================
  // 5. HEADER URL EXTRACTOR POPUP (YT / REEL -> VIDEO, AUDIO, STORY)
  // =========================================================================
  $('openUrlExtractorBtn').onclick = () => {
    closeActionsPopup();
    $('urlExtractorModal').classList.remove('hidden');
    $('extractUrlInput').focus();
  };
  $('closeUrlExtractorBtn').onclick = () => $('urlExtractorModal').classList.add('hidden');

  $('runExtractBtn').onclick = async () => {
    const url = $('extractUrlInput').value.trim();
    if (!url) {
      setStatusLog($('extractStatusLog'), 'Please paste a YouTube or Instagram Reel URL first.', 'error');
      return;
    }
    try {
      const parsed = new URL(url);
      const host = (parsed.hostname || '').toLowerCase();
      if (host === window.location.hostname.toLowerCase() || host.includes('indexing-flow.onrender.com') || host === 'localhost' || host === '127.0.0.1') {
        setStatusLog($('extractStatusLog'), 'Invalid URL: That is the studio website link. Please paste a YouTube or Instagram Reel video URL.', 'error');
        return;
      }
    } catch {
      setStatusLog($('extractStatusLog'), 'Please enter a valid YouTube or Instagram Reel URL starting with https://', 'error');
      return;
    }
    $('runExtractBtn').disabled = true;
    setStatusLog($('extractStatusLog'), 'Downloading video, extracting audio, and transcribing story...');

    try {
      const res = await apiJson('/api/extract/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, language: $('extractLangSelect').value })
      });

      if (res.video_url) {
        $('extVideoPreview').src = res.video_url;
        $('extVideoPreview').classList.remove('hidden');
        $('extDlVideoLink').href = `${res.video_url}?download=1`;
        $('extDlVideoLink').classList.remove('hidden');
      }

      const playAud = res.audio_mp3_url || res.audio_wav_url;
      if (playAud) {
        $('extAudioPreview').src = playAud;
        $('extAudioPreview').classList.remove('hidden');
      } else {
        $('extAudioPreview').classList.add('hidden');
      }
      if (res.audio_mp3_url) {
        const extLabel = res.audio_mp3_url.endsWith('.aac') ? 'AAC' : (res.audio_mp3_url.endsWith('.m4a') ? 'M4A' : 'MP3');
        $('extDlMp3Link').textContent = `⬇ ${extLabel}`;
        $('extDlMp3Link').href = `${res.audio_mp3_url}?download=1`;
        $('extDlMp3Link').classList.remove('hidden');
      } else {
        $('extDlMp3Link').classList.add('hidden');
      }
      if (res.audio_wav_url) {
        $('extDlWavLink').href = `${res.audio_wav_url}?download=1`;
        $('extDlWavLink').classList.remove('hidden');
      } else {
        $('extDlWavLink').classList.add('hidden');
      }

      $('extStoryTextarea').value = res.transcript_text || '';
      $('extDlTxtLink').href = `${res.txt_url}?download=1`;
      $('extDlTxtLink').classList.remove('hidden');
      $('extDlSrtLink').href = `${res.srt_url}?download=1`;
      $('extDlSrtLink').classList.remove('hidden');

      if (res.transcribe_error) {
        setStatusLog($('extractStatusLog'), `Video & Audio ready! Transcription note: ${res.transcribe_error}`, 'error');
      } else if (res.has_audio === false) {
        setStatusLog($('extractStatusLog'), `✓ Ready: "${res.title}" (${res.duration}s) — This source video contains no audio track.`, 'ok');
      } else {
        const codecInfo = res.audio_codec ? ` • Audio: ${res.audio_codec.toUpperCase()}` : '';
        setStatusLog($('extractStatusLog'), `✓ Ready: "${res.title}" (${res.duration}s${codecInfo}) — Video, Audio, and Story are ready to download separately.`, 'ok');
      }
    } catch (err) {
      setStatusLog($('extractStatusLog'), `Error: ${err.message}`, 'error');
    } finally {
      $('runExtractBtn').disabled = false;
    }
  };

  $('extCopyStoryBtn').onclick = async () => {
    const txt = $('extStoryTextarea').value.trim();
    if (!txt) return;
    await navigator.clipboard.writeText(txt);
    setStatusLog($('extractStatusLog'), '✓ Story copied to clipboard!', 'ok');
  };

  $('extSendToPromptBtn').onclick = () => {
    const txt = $('extStoryTextarea').value.trim();
    if (txt) {
      if ($('storyTextInput')) $('storyTextInput').value = txt;
      else $('storyPromptInput').value = txt;
      savePromptDraft();
      autoResizePrompt();
      $('urlExtractorModal').classList.add('hidden');
      setStatusLog($('promptStatusLog'), '✓ Extracted story added to Story Paste Area — write instructions below and click → to generate!', 'ok');
    }
  };

  checkAuthAndBoot();
})();
