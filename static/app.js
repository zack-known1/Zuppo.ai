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
    selectedModel: 'gemini-3.5-flash-lite',
    attachedAudioFile: null,
    attachedMediaRefs: [],
    activeRunId: null,
    runs: []
  };
  let toastTimerId = null;
  let gateObserver = null;
  let gateWatchdogId = null;

  const SAMPLE_PROMPTS = {
    kisan: 'Ek garib lakadhara jungle mein ped kaat raha tha. Achanak uski kulhadi paas ki nadi mein gir gayi aur woh rone laga. Tab jalpari aayi aur uski imaandari dekh kar usko sone ki kulhadi inaam mein di. Khush hokar woh ghar gaya.',
    chai: 'Motu Halwai aur Pappu ne ek naya chai-samosa stall khola. Pehle din itni bheed aayi ki dono confuse ho gaye, Pappu ne chai mein namak daal diya! Customer gussa hua lekin Motu ne mazaak se sabko hasa diya.',
    dosti: 'Do dost Ram aur Shyam jungle ke raste ja rahe the. Saamne ek bada bhalu aa gaya. Ram ped par chadh gaya aur Shyam zameen par saans rok kar let gaya. Bhalu soongh kar chala gaya. Seekh: Musibat mein saath dene wala hi saccha dost hota hai.'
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
    el.classList.remove('ok', 'error', 'hidden');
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
      ? 15000
      : (autoHideMs > 0 ? autoHideMs : (isToast && (mode === 'ok' || mode === 'error') ? (mode === 'error' ? 6500 : 4200) : 0));
    if (isToast && effectiveAutoMs > 0) {
      toastTimerId = setTimeout(() => {
        el.classList.add('hidden');
      }, effectiveAutoMs);
    }
  }

  function savePromptDraft() {
    try {
      localStorage.setItem('zuppo_prompt_draft', JSON.stringify({
        prompt: $('storyPromptInput')?.value || '',
        aspect: $('storyAspectSelect')?.value || '9:16',
        lang: $('storyLangSelect')?.value || 'hinglish',
        dur: $('storyDurationInput')?.value || '',
        handle: $('storyHandleInput')?.value || '@zuppo.ai4'
      }));
    } catch {}
  }

  function autoResizePrompt() {
    const ta = $('storyPromptInput');
    if (!ta) return;
    const maxH = 220;
    const minH = 46;
    ta.style.height = 'auto';
    const nextH = Math.max(minH, Math.min(maxH, ta.scrollHeight));
    ta.style.height = `${nextH}px`;
    ta.style.overflowY = ta.scrollHeight > maxH ? 'auto' : 'hidden';
  }

  function restorePromptDraft() {
    try {
      const raw = localStorage.getItem('zuppo_prompt_draft');
      if (!raw) return;
      const d = JSON.parse(raw);
      if (d.prompt && !$('storyPromptInput').value.trim()) $('storyPromptInput').value = d.prompt;
      if (d.aspect && $('storyAspectSelect')) $('storyAspectSelect').value = d.aspect;
      if (d.lang && $('storyLangSelect')) $('storyLangSelect').value = d.lang;
      if (d.dur && $('storyDurationInput')) $('storyDurationInput').value = d.dur;
      if (d.handle && $('storyHandleInput')) $('storyHandleInput').value = d.handle;
      autoResizePrompt();
    } catch {}
  }

  if ($('promptStatusLog')) {
    $('promptStatusLog').onclick = e => {
      if (e.target.tagName !== 'A' && !e.target.classList.contains('toast-reconnect-btn')) {
        $('promptStatusLog').classList.add('hidden');
      }
    };
  }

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
          await enterStudioWorkspace(auth.user);
          if (auth.needs_google_reauth) {
            setStatusLog($('promptStatusLog'), 'Google token expire ho gaya hai — Gemini chalane ke liye 1 click mein dubara connect karein.', 'error');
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
    if ($('accessGateEmail')) {
      $('accessGateEmail').textContent = user.email || user.name || 'Google Account';
    }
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

    if ($('adminPanelLink')) {
      $('adminPanelLink').classList.toggle('hidden', !state.isAdmin);
    }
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
    if ($('storyPromptInput')) {
      if (!$('storyPromptInput').dataset.boundResize) {
        $('storyPromptInput').dataset.boundResize = '1';
        $('storyPromptInput').addEventListener('input', () => {
          savePromptDraft();
          autoResizePrompt();
        });
      }
      autoResizePrompt();
    }
    await Promise.all([loadModelCatalog(), loadRunsHistory()]);
  }

  async function submitAccessGate() {
    const name = ($('accessGateName') ? $('accessGateName').value : '').trim();
    const code = ($('accessGateCode') ? $('accessGateCode').value : '').trim().toUpperCase();
    const errEl = $('accessGateError');
    if (!name || !code) {
      if (errEl) {
        errEl.textContent = 'Apna Name aur Admin se mila Unique ID dono daalein.';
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
      const statusTxt = p.connected ? (p.source === 'google_oauth' ? 'Google OAuth ✓' : 'Connected ✓') : 'Key Needed';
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
    const val = $('unifiedModelSelect').value || 'gemini::gemini-3.5-flash-lite';
    const [prov, mod] = val.split('::');
    state.selectedProvider = prov || 'gemini';
    state.selectedModel = mod || '';
    $('arenaCustomWrap').classList.toggle('hidden', !(prov === 'arena' && mod === '__custom__'));
  }

  $('unifiedModelSelect').onchange = syncSelectedModelState;

  function getActiveModelPayload() {
    const prov = state.selectedProvider;
    const mod = state.selectedModel === '__custom__'
      ? ($('arenaCustomModelInput').value.trim() || 'google/gemini-2.5-pro')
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
    $('modelModalSub').textContent = p.id === 'gemini'
      ? 'Apni Gemini API key daalein (aapki key sirf aapke account mein private rahegi, kisi aur user ke saath share nahi hogi).'
      : `${p.name} connect karne ke liye apni private API key daalein.`;

    $('modalBaseUrlWrap').classList.toggle('hidden', !p.supports_custom_base_url);
    $('modalBaseUrlInput').value = p.base_url || p.default_base_url || '';
    $('modalKeyHint').textContent = p.key_hint ? `(${p.key_hint})` : '';
    $('modalApiKeyInput').value = '';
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

  $('modalDisconnectBtn').onclick = async () => {
    const pid = $('modalProviderSelect').value;
    await apiJson('/api/models/disconnect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: pid })
    });
    await loadModelCatalog();
    syncModalProviderFields();
    setStatusLog($('modalModelStatus'), 'Saved key removed.', '');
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
      if ($('storyPromptInput')) $('storyPromptInput').focus();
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

  // Paste screenshot directly into Story Prompt textarea
  $('storyPromptInput').addEventListener('paste', e => {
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
      $('storyPromptInput').value = SAMPLE_PROMPTS[key];
      savePromptDraft();
      autoResizePrompt();
    }
    $('samplePromptSelect').value = '';
  };

  $('historySelect').onchange = () => {
    const rid = $('historySelect').value;
    if (!rid) return;
    const found = state.runs.find(r => r.run_id === rid);
    if (found) loadPreviewRun(found);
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
      return Math.max(5, Math.min(300, Math.round(parseFloat(minMatch[1]) * 60 * 10) / 10));
    }
    const secMatch = txt.match(/^(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds)?$/);
    if (secMatch) {
      return Math.max(5, Math.min(300, Math.round(parseFloat(secMatch[1]) * 10) / 10));
    }
    return null;
  }

  async function runGeneration() {
    const prompt = $('storyPromptInput').value.trim();
    if (prompt.length < 4 && !state.attachedMediaRefs.length) {
      setStatusLog($('promptStatusLog'), 'Pehle story likhein ya reference video/image attach karein.', 'error');
      $('storyPromptInput').focus();
      return;
    }

    const { provider, model } = getActiveModelPayload();
    const activeProv = state.providers.find(x => x.id === provider);
    if (!activeProv || !activeProv.connected) {
      if (provider === 'gemini') {
        setStatusLog(
          $('promptStatusLog'),
          'Gemini key set nahi hai — bottom-left Profile avatar -> API Keys mein apni Gemini API key connect karein.',
          'error'
        );
      } else {
        setStatusLog(
          $('promptStatusLog'),
          `${activeProv ? activeProv.name : provider} connected nahi hai — bottom-left Profile avatar -> API Keys se connect karein.`,
          'error'
        );
      }
      return;
    }

    const parsedDur = parseDurationInput($('storyDurationInput').value);
    const payload = {
      prompt,
      provider,
      model,
      lang: $('storyLangSelect').value,
      aspect_ratio: $('storyAspectSelect').value,
      target_duration: parsedDur,
      handle: $('storyHandleInput').value.trim() || '@zuppo.ai4',
      use_base_template: false,
      reference_ids: state.attachedMediaRefs.map(x => x.ref_id)
    };

    $('generateVideoBtn').disabled = true;
    setStatusLog(
      $('promptStatusLog'),
      `Generating video script via ${activeProv.badge} (${model})...`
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

      setStatusLog(
        $('promptStatusLog'),
        `✓ Ready (${res.duration}s • ${res.clips_count} scenes). Right side mein preview aur MP4 download karein!`,
        'ok'
      );
      loadPreviewRun(res);
      await loadRunsHistory();
    } catch (err) {
      setStatusLog($('promptStatusLog'), `Error: ${err.message}`, 'error');
    } finally {
      $('generateVideoBtn').disabled = false;
    }
  }

  $('generateVideoBtn').onclick = () => runGeneration();

  $('storyPromptInput').addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      runGeneration();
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
    if (msg.type === 'EDITOR_STATE') {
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
      setStatusLog($('extractStatusLog'), 'Pehle YouTube ya Instagram Reel URL paste karein.', 'error');
      return;
    }
    try {
      const parsed = new URL(url);
      const host = (parsed.hostname || '').toLowerCase();
      if (host === window.location.hostname.toLowerCase() || host.includes('indexing-flow.onrender.com') || host === 'localhost' || host === '127.0.0.1') {
        setStatusLog($('extractStatusLog'), 'Galat URL: Yeh studio website ka link hai. Kripya YouTube ya Instagram Reel ka video URL paste karein.', 'error');
        return;
      }
    } catch {
      setStatusLog($('extractStatusLog'), 'Sahi YouTube ya Instagram Reel URL paste karein (https://... se shuru hona chahiye).', 'error');
      return;
    }
    $('runExtractBtn').disabled = true;
    setStatusLog($('extractStatusLog'), 'Video download, audio extract aur story transcribe ho rahi hai...');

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
        setStatusLog($('extractStatusLog'), `Video & Audio ready! Story transcribe note: ${res.transcribe_error}`, 'error');
      } else if (res.has_audio === false) {
        setStatusLog($('extractStatusLog'), `✓ Ready: "${res.title}" (${res.duration}s) — Is source video mein audio track nahi hai.`, 'ok');
      } else {
        const codecInfo = res.audio_codec ? ` • Audio: ${res.audio_codec.toUpperCase()}` : '';
        setStatusLog($('extractStatusLog'), `✓ Ready: "${res.title}" (${res.duration}s${codecInfo}) — Video, Audio aur Story teeno alag download kar sakte hain.`, 'ok');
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
    setStatusLog($('extractStatusLog'), '✓ Puri story clipboard mein copy ho gayi!', 'ok');
  };

  $('extSendToPromptBtn').onclick = () => {
    const txt = $('extStoryTextarea').value.trim();
    if (txt) {
      $('storyPromptInput').value = txt;
      savePromptDraft();
      autoResizePrompt();
      $('urlExtractorModal').classList.add('hidden');
      setStatusLog($('promptStatusLog'), '✓ Extracted story prompt mein aa gayi hai — ab format chunkar → dabayein!', 'ok');
    }
  };

  checkAuthAndBoot();
})();
