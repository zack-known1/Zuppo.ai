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
    selectedModel: 'gemini-2.5-flash',
    mode: 'new',
    currentBlueprint: null,
    currentRenderSceneBody: '',
    currentHelpersSource: '',
    currentRenderersMap: {},
    selectedClipUid: '',
    playheadSec: 0,
    historyStack: [],
    historyIndex: -1,
    attachedAudioFile: null,
    attachedMediaRefs: [],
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

  function setStatusLog(el, text, mode = '', autoHideMs = 0, fallbackFn = null) {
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
    if (isToast && typeof fallbackFn === 'function') {
      const fbBtn = document.createElement('button');
      fbBtn.type = 'button';
      fbBtn.className = 'toast-fallback-btn';
      fbBtn.textContent = '⚡ Use Zero-API Fallback';
      fbBtn.onclick = ev => {
        ev.stopPropagation();
        el.classList.add('hidden');
        fallbackFn();
      };
      el.appendChild(fbBtn);
    }

    const effectiveAutoMs = (needsReauth || typeof fallbackFn === 'function')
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
    if ($('undoEditBtn')) $('undoEditBtn').disabled = state.historyIndex <= 0;
    if ($('redoEditBtn')) $('redoEditBtn').disabled = state.historyIndex < 0 || state.historyIndex >= state.historyStack.length - 1;
    if ($('modeEditBtn')) {
      $('modeEditBtn').title = state.currentBlueprint
        ? 'Modify ONLY requested scenes/props/subtitles of current video'
        : 'Generate a video first to unlock Edit Current mode';
    }
  }

  function _openHistoryIdb() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('no-idb'));
      const req = window.indexedDB.open('zuppo_project_state_v1', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('projectState')) db.createObjectStore('projectState');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function persistProjectHistory() {
    const trimmed = state.historyStack.slice(-12);
    const offset = state.historyStack.length - trimmed.length;
    const payload = {
      stack: trimmed,
      index: Math.max(-1, state.historyIndex - offset)
    };
    try {
      localStorage.setItem('zuppo_project_history_v1', JSON.stringify(payload));
    } catch {}
    _openHistoryIdb().then(db => {
      try {
        const tx = db.transaction('projectState', 'readwrite');
        tx.objectStore('projectState').put(payload, 'history');
      } catch {}
    }).catch(() => {});
  }

  function restoreProjectHistory() {
    const applyParsed = parsed => {
      if (parsed && Array.isArray(parsed.stack) && parsed.stack.length) {
        state.historyStack = parsed.stack;
        state.historyIndex = Math.max(0, Math.min(parsed.stack.length - 1, Number(parsed.index ?? parsed.stack.length - 1)));
        const snap = state.historyStack[state.historyIndex];
        if (snap && snap.blueprint) {
          state.currentBlueprint = snap.blueprint;
          state.currentRenderSceneBody = snap.renderSceneBody || '';
          state.currentHelpersSource = snap.sceneHelpersSource || '';
          state.currentRenderersMap = snap.sceneRenderersMap || {};
        }
      }
      updateHistoryButtonsUI();
    };
    try {
      const raw = localStorage.getItem('zuppo_project_history_v1');
      if (raw) applyParsed(JSON.parse(raw));
    } catch {}
    _openHistoryIdb().then(db => {
      const tx = db.transaction('projectState', 'readonly');
      const r = tx.objectStore('projectState').get('history');
      r.onsuccess = () => {
        if (r.result && (!state.historyStack.length)) applyParsed(r.result);
      };
    }).catch(() => {});
    updateHistoryButtonsUI();
  }

  function pushHistorySnapshot(res) {
    if (!res || !res.blueprint || !Object.keys(res.blueprint).length) return;
    const snap = {
      blueprint: res.blueprint,
      renderSceneBody: res.render_scene_body || '',
      sceneHelpersSource: res.scene_helpers_source || '',
      sceneRenderersMap: res.scene_renderers_map || {},
      lang: $('storyLangSelect')?.value || 'hinglish',
      aspectRatio: res.aspect_ratio || $('storyAspectSelect')?.value || '9:16',
      handle: $('storyHandleInput')?.value.trim() || '@zuppo.ai4',
      mode: res.mode || state.mode,
      runId: res.run_id || null
    };
    state.currentBlueprint = snap.blueprint;
    state.currentRenderSceneBody = snap.renderSceneBody;
    state.currentHelpersSource = snap.sceneHelpersSource;
    state.currentRenderersMap = snap.sceneRenderersMap;
    state.historyStack = state.historyStack.slice(0, state.historyIndex + 1);
    state.historyStack.push(snap);
    if (state.historyStack.length > 15) state.historyStack.shift();
    state.historyIndex = state.historyStack.length - 1;
    persistProjectHistory();
    updateHistoryButtonsUI();
  }

  async function applyHistoryStep(delta) {
    const targetIdx = state.historyIndex + delta;
    if (targetIdx < 0 || targetIdx >= state.historyStack.length) return;
    const snap = state.historyStack[targetIdx];
    if (!snap || !snap.blueprint) return;
    if ($('undoEditBtn')) $('undoEditBtn').disabled = true;
    if ($('redoEditBtn')) $('redoEditBtn').disabled = true;
    setStatusLog($('promptStatusLog'), `${delta < 0 ? 'Undoing' : 'Redoing'} edit...`);
    try {
      const res = await apiJson('/api/studio/runs/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          blueprint: snap.blueprint,
          render_scene_body: snap.renderSceneBody || '',
          scene_helpers_source: snap.sceneHelpersSource || '',
          scene_renderers_map: snap.sceneRenderersMap || {},
          lang: snap.lang || 'hinglish',
          aspect_ratio: snap.aspectRatio || '9:16',
          handle: snap.handle || '@zuppo.ai4',
          mode: snap.mode || 'edit'
        })
      });
      state.historyIndex = targetIdx;
      state.currentBlueprint = res.blueprint || snap.blueprint;
      state.currentRenderSceneBody = res.render_scene_body || snap.renderSceneBody || '';
      state.currentHelpersSource = res.scene_helpers_source || snap.sceneHelpersSource || '';
      state.currentRenderersMap = res.scene_renderers_map || snap.sceneRenderersMap || {};
      persistProjectHistory();
      loadPreviewRun(res);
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
      if (btn.dataset.mode === 'edit' && !state.currentBlueprint) {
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
  restoreProjectHistory();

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
        opt.textContent = `${p.connected ? '' : '🔒 '}${p.badge}: ${m}`;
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
    const val = $('unifiedModelSelect').value || 'gemini::gemini-2.5-flash';
    const [prov, mod] = val.split('::');
    state.selectedProvider = prov || 'gemini';
    state.selectedModel = mod || '';
    $('arenaCustomWrap').classList.toggle('hidden', !(prov === 'arena' && mod === '__custom__'));
  }

  $('unifiedModelSelect').onchange = syncSelectedModelState;

  function getActiveModelPayload() {
    const prov = state.selectedProvider;
    const mod = state.selectedModel === '__custom__'
      ? ($('arenaCustomModelInput').value.trim() || 'google/gemini-2.5-flash')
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
      if (bp && bp.blueprint && Object.keys(bp.blueprint).length) {
        state.currentBlueprint = bp.blueprint;
        state.currentRenderSceneBody = bp.render_scene_body || '';
        state.currentHelpersSource = bp.scene_helpers_source || '';
        state.currentRenderersMap = bp.scene_renderers_map || {};
        updateHistoryButtonsUI();
      }
    } catch {}
  };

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

  async function runGeneration(allowFallback = false) {
    const story = ($('storyTextInput')?.value || '').trim();
    const prompt = ($('storyPromptInput')?.value || '').trim();
    if (state.mode === 'edit' && !state.currentBlueprint) {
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
      mode: state.mode,
      current_blueprint: state.mode === 'edit' ? state.currentBlueprint : null,
      current_render_scene_body: state.mode === 'edit' ? state.currentRenderSceneBody : null,
      current_helpers_source: state.mode === 'edit' ? state.currentHelpersSource : null,
      current_renderers_map: state.mode === 'edit' ? state.currentRenderersMap : null,
      selected_clip_id: state.selectedClipUid || '',
      playhead_sec: state.playheadSec || 0,
      allow_fallback: Boolean(allowFallback)
    };

    $('generateVideoBtn').disabled = true;
    const modeLabel = state.mode === 'edit' ? 'Applying surgical patch' : (state.mode === 'clone' ? 'Cloning reference video' : 'Generating Story Blueprint & scenes');
    setStatusLog(
      $('promptStatusLog'),
      allowFallback
        ? 'Generating via Zero-API Smart Engine...'
        : `${modeLabel} via ${activeProv.badge} (${model})...`
    );

    try {
      const res = await apiJson('/api/studio/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (state.attachedAudioFile) {
        setStatusLog($('promptStatusLog'), 'Syncing attached audio...');
        const fd = new FormData();
        fd.append('file', state.attachedAudioFile);
        await apiJson(`/api/studio/runs/${res.run_id}/audio`, { method: 'POST', body: fd });
      }

      if (res.quota) renderQuotaPill(res.quota);
      pushHistorySnapshot(res);
      const usedTag = res.provider === 'zuppo_local' ? 'Smart Engine (Zero-API)' : `${res.provider}/${res.model}`;
      const vrWarns = Array.isArray(res.validation_report?.warnings) ? res.validation_report.warnings.slice() : [];
      if (res.conflict_warning) vrWarns.unshift(res.conflict_warning);
      if (vrWarns.length) {
        setStatusLog(
          $('promptStatusLog'),
          `⚠ Ready (${res.duration}s • ${res.clips_count} scenes via ${usedTag}): ${vrWarns.join(' ')}`,
          'warn'
        );
      } else {
        setStatusLog(
          $('promptStatusLog'),
          `✓ Ready (${res.duration}s • ${res.clips_count} scenes via ${usedTag}). Use Edit Current for follow-up fixes!`,
          'ok'
        );
      }
      loadPreviewRun(res);
      await loadRunsHistory();
    } catch (err) {
      const canOfferFallback = provider !== 'zuppo_local' && !allowFallback;
      setStatusLog(
        $('promptStatusLog'),
        `Cloud Error: ${err.message}`,
        'error',
        0,
        canOfferFallback ? () => runGeneration(true) : null
      );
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
    if ($('previewExportUserJsBtn')) $('previewExportUserJsBtn').disabled = !enabled;
    if ($('actionsPopupHint')) $('actionsPopupHint').classList.toggle('hidden', enabled);
    if (!enabled && $('studioActionsWrap')) {
      $('studioActionsWrap').style.setProperty('--editor-offset', '0px');
    }
  }

  function loadPreviewRun(run) {
    state.activeRunId = run.run_id;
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
  if ($('previewExportUserJsBtn')) {
    $('previewExportUserJsBtn').onclick = () => {
      closeActionsPopup();
      sendToPreview({ type: 'EXPORT_USERJS' });
    };
  }

  // Import standalone .user.js modal
  if ($('openImportUserJsBtn')) {
    $('openImportUserJsBtn').onclick = () => {
      closeActionsPopup();
      $('importUserJsStatus')?.classList.add('hidden');
      $('importUserJsModal')?.classList.remove('hidden');
    };
  }
  if ($('closeImportUserJsBtn')) {
    $('closeImportUserJsBtn').onclick = () => $('importUserJsModal')?.classList.add('hidden');
  }
  if ($('pickUserJsFileBtn') && $('userJsFileInput')) {
    $('pickUserJsFileBtn').onclick = () => $('userJsFileInput').click();
    $('userJsFileInput').onchange = async e => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      $('importUserJsTextarea').value = await f.text();
      e.target.value = '';
    };
  }
  if ($('runImportUserJsBtn')) {
    $('runImportUserJsBtn').onclick = async () => {
      if ($('confirmUserJsSandboxChk') && !$('confirmUserJsSandboxChk').checked) {
        setStatusLog($('importUserJsStatus'), 'Enable sandboxed execution checkbox first to safely import external scripts.', 'error');
        return;
      }
      const script = ($('importUserJsTextarea')?.value || '').trim();
      if (script.length < 20) {
        setStatusLog($('importUserJsStatus'), 'Paste a standalone .user.js animation script first.', 'error');
        return;
      }
      $('runImportUserJsBtn').disabled = true;
      setStatusLog($('importUserJsStatus'), 'Verifying scenes inside sandbox & mounting...');
      try {
        const res = await apiJson('/api/studio/import-userjs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            script,
            handle: $('storyHandleInput')?.value.trim() || '@zuppo.ai4',
            lang: $('storyLangSelect')?.value || 'hinglish',
            aspect_ratio: $('storyAspectSelect')?.value || '9:16'
          })
        });
        pushHistorySnapshot(res);
        loadPreviewRun(res);
        await loadRunsHistory();
        $('importUserJsModal')?.classList.add('hidden');
        setStatusLog($('promptStatusLog'), `✓ Imported "${res.title}" (${res.duration}s • ${res.clips_count} scenes) into Sandbox Studio!`, 'ok');
      } catch (err) {
        setStatusLog($('importUserJsStatus'), `Import Error: ${err.message}`, 'error');
      } finally {
        $('runImportUserJsBtn').disabled = false;
      }
    };
  }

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
