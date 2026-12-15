/**
 * Zuppo AI Video Studio — Frontend Controller
 * Home Google Auth Gate -> Split Studio (Left: Model Connect + Prompt, Right: Live Video Preview & MP4 Download Only)
 */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);

  const state = {
    user: null,
    googleOAuthConfigured: false,
    redirectUri: '',
    providers: [],
    activeProviderId: 'gemini',
    attachedAudioFile: null,
    activeRunId: null,
    runs: []
  };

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

  function setStatusLog(el, text, mode = '') {
    el.textContent = text;
    el.classList.remove('ok', 'error', 'hidden');
    if (mode) el.classList.add(mode);
  }

  // =========================================================================
  // 1. GOOGLE ACCOUNT AUTH FLOW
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
      $('oauthRedirectUri').textContent = state.redirectUri;

      if (auth.authenticated && auth.user) {
        enterStudioWorkspace(auth.user);
      } else {
        showHomeAuthView();
      }
    } catch (err) {
      $('homeAuthError').textContent = err.message;
      $('homeAuthError').classList.remove('hidden');
      showHomeAuthView();
    }
  }

  function showHomeAuthView() {
    state.user = null;
    $('homeAuthView').classList.remove('hidden');
    $('studioView').classList.add('hidden');
  }

  async function enterStudioWorkspace(user) {
    state.user = user;
    $('homeAuthView').classList.add('hidden');
    $('googleModal').classList.add('hidden');
    $('studioView').classList.remove('hidden');

    $('userDisplayEmail').textContent = user.email || user.name || 'Google User';
    const avatarEl = $('userAvatar');
    if (user.picture) {
      avatarEl.innerHTML = `<img src="${user.picture}" alt="Avatar" />`;
    } else {
      avatarEl.textContent = (user.name || user.email || 'G').trim().charAt(0).toUpperCase();
    }

    await Promise.all([loadModelCatalog(), loadRunsHistory()]);
  }

  $('googleLoginBtn').onclick = async () => {
    $('homeAuthError').classList.add('hidden');
    try {
      const data = await apiJson('/api/auth/google/login');
      if (data.auth_url) {
        window.location.href = data.auth_url;
        return;
      }
      $('modalAuthError').classList.add('hidden');
      $('googleModal').classList.remove('hidden');
      $('localGoogleEmail').focus();
    } catch (err) {
      $('homeAuthError').textContent = err.message;
      $('homeAuthError').classList.remove('hidden');
    }
  };

  $('closeGoogleModalBtn').onclick = () => $('googleModal').classList.add('hidden');

  $('localGoogleSubmitBtn').onclick = async () => {
    $('modalAuthError').classList.add('hidden');
    const email = $('localGoogleEmail').value.trim();
    const name = $('localGoogleName').value.trim();
    try {
      $('localGoogleSubmitBtn').disabled = true;
      const res = await apiJson('/api/auth/google/local-connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, name })
      });
      if (res.authenticated && res.user) {
        await enterStudioWorkspace(res.user);
      }
    } catch (err) {
      $('modalAuthError').textContent = err.message;
      $('modalAuthError').classList.remove('hidden');
    } finally {
      $('localGoogleSubmitBtn').disabled = false;
    }
  };

  $('saveOAuthBtn').onclick = async () => {
    $('modalAuthError').classList.add('hidden');
    const client_id = $('oauthClientIdInput').value.trim();
    const client_secret = $('oauthClientSecretInput').value.trim();
    try {
      $('saveOAuthBtn').disabled = true;
      await apiJson('/api/auth/google/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id, client_secret })
      });
      const loginData = await apiJson('/api/auth/google/login');
      if (loginData.auth_url) {
        window.location.href = loginData.auth_url;
      }
    } catch (err) {
      $('modalAuthError').textContent = err.message;
      $('modalAuthError').classList.remove('hidden');
    } finally {
      $('saveOAuthBtn').disabled = false;
    }
  };

  $('logoutBtn').onclick = async () => {
    await apiJson('/api/auth/logout', { method: 'POST' }).catch(() => {});
    $('previewFrame').src = 'about:blank';
    $('previewFrame').classList.add('hidden');
    $('emptyPreviewState').classList.remove('hidden');
    showHomeAuthView();
  };

  // =========================================================================
  // 2. CONNECT TO MODEL (GEMINI, CLAUDE, ARENA.AI, GROK, DEEPSEEK, OPENAI)
  // =========================================================================
  async function loadModelCatalog() {
    const data = await apiJson('/api/models/catalog');
    state.providers = data.providers || [];
    if (!state.providers.some(p => p.id === state.activeProviderId) && state.providers.length) {
      state.activeProviderId = state.providers[0].id;
    }
    const connectedFirst = state.providers.find(p => p.connected);
    if (connectedFirst && !state.providers.find(p => p.id === state.activeProviderId)?.connected) {
      state.activeProviderId = connectedFirst.id;
    }
    renderProviderGrid();
    renderSelectedProviderDetails();
  }

  function renderProviderGrid() {
    const grid = $('providerGrid');
    grid.innerHTML = '';
    state.providers.forEach(p => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `prov-chip${p.id === state.activeProviderId ? ' active' : ''}`;
      btn.innerHTML = `<span class="dot${p.connected ? ' connected' : ''}"></span><span>${p.badge}</span>`;
      btn.onclick = () => {
        state.activeProviderId = p.id;
        $('modelStatusLog').classList.add('hidden');
        renderProviderGrid();
        renderSelectedProviderDetails();
      };
      grid.appendChild(btn);
    });
  }

  function renderSelectedProviderDetails() {
    const p = state.providers.find(x => x.id === state.activeProviderId);
    if (!p) return;

    const badge = $('modelConnBadge');
    if (p.connected) {
      badge.textContent = 'Connected ✓';
      badge.className = 'status-badge ok';
      $('keyHintLabel').textContent = p.key_hint ? `Key: ${p.key_hint}` : 'Connected';
      $('disconnectModelBtn').classList.remove('hidden');
    } else {
      badge.textContent = 'Not Connected';
      badge.className = 'status-badge warn';
      $('keyHintLabel').textContent = '';
      $('disconnectModelBtn').classList.add('hidden');
    }

    const sel = $('modelSelect');
    sel.innerHTML = '';
    p.models.forEach(m => {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = m;
      if (m === p.selected_model) opt.selected = true;
      sel.appendChild(opt);
    });
    if (p.id === 'arena') {
      const cust = document.createElement('option');
      cust.value = '__custom__';
      cust.textContent = 'Custom Model ID...';
      if (!p.models.includes(p.selected_model) && p.selected_model) {
        cust.selected = true;
        $('customModelInput').value = p.selected_model;
      }
      sel.appendChild(cust);
    }

    $('customModelWrap').classList.toggle('hidden', sel.value !== '__custom__');
    $('baseUrlWrap').classList.toggle('hidden', !p.supports_custom_base_url);
    $('baseUrlInput').value = p.base_url || p.default_base_url || '';
    $('modelApiKeyInput').value = '';
    $('modelApiKeyInput').placeholder = p.connected
      ? `Saved (${p.key_hint}) — paste new key to replace`
      : p.key_placeholder;
  }

  $('modelSelect').onchange = () => {
    $('customModelWrap').classList.toggle('hidden', $('modelSelect').value !== '__custom__');
  };

  function getChosenModelName() {
    const val = $('modelSelect').value;
    if (val === '__custom__') {
      return $('customModelInput').value.trim();
    }
    return val;
  }

  $('connectModelBtn').onclick = async () => {
    const p = state.providers.find(x => x.id === state.activeProviderId);
    if (!p) return;
    const api_key = $('modelApiKeyInput').value.trim();
    const model = getChosenModelName();
    const base_url = $('baseUrlInput').value.trim();

    $('connectModelBtn').disabled = true;
    setStatusLog($('modelStatusLog'), `Testing connection to ${p.name}...`);
    try {
      const res = await apiJson('/api/models/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: p.id, model, api_key: api_key || null, base_url: base_url || null })
      });
      setStatusLog($('modelStatusLog'), `✓ ${res.message}`, 'ok');
      await loadModelCatalog();
    } catch (err) {
      setStatusLog($('modelStatusLog'), `Error: ${err.message}`, 'error');
    } finally {
      $('connectModelBtn').disabled = false;
    }
  };

  $('disconnectModelBtn').onclick = async () => {
    await apiJson('/api/models/disconnect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: state.activeProviderId })
    });
    setStatusLog($('modelStatusLog'), 'Disconnected.', '');
    await loadModelCatalog();
  };

  // =========================================================================
  // 3. STORY PROMPT -> VIDEO GENERATION & HIDDEN ENGINE EXECUTION
  // =========================================================================
  document.querySelectorAll('.sample-chip').forEach(btn => {
    btn.onclick = () => {
      const key = btn.dataset.sample;
      if (SAMPLE_PROMPTS[key]) {
        $('storyPromptInput').value = SAMPLE_PROMPTS[key];
      }
    };
  });

  $('attachAudioBtn').onclick = () => $('attachAudioInput').click();
  $('attachAudioInput').onchange = e => {
    const f = e.target.files && e.target.files[0];
    if (f) {
      state.attachedAudioFile = f;
      $('attachAudioBtn').textContent = `✓ ${f.name.slice(0, 14)}`;
    }
  };

  async function runGeneration(useBaseTemplate = false) {
    const prompt = $('storyPromptInput').value.trim();
    if (!useBaseTemplate && prompt.length < 4) {
      setStatusLog($('promptStatusLog'), 'Pehle left box mein apni story ya video prompt likhein.', 'error');
      $('storyPromptInput').focus();
      return;
    }

    const activeProv = state.providers.find(x => x.id === state.activeProviderId);
    if (!useBaseTemplate && (!activeProv || !activeProv.connected)) {
      setStatusLog(
        $('promptStatusLog'),
        `${activeProv ? activeProv.name : 'Model'} connected nahi hai. Upar API key daalkar 'Connect & Test' karein.`,
        'error'
      );
      return;
    }

    const durVal = $('storyDurationSelect').value;
    const payload = {
      prompt,
      provider: state.activeProviderId,
      model: getChosenModelName(),
      lang: $('storyLangSelect').value,
      target_duration: durVal ? parseFloat(durVal) : null,
      handle: $('storyHandleInput').value.trim() || '@zuppo.ai4',
      use_base_template: useBaseTemplate
    };

    $('generateVideoBtn').disabled = true;
    $('runBaseTemplateBtn').disabled = true;
    setStatusLog(
      $('promptStatusLog'),
      useBaseTemplate
        ? 'Loading base Tampermonkey video preview...'
        : `1/2 ${activeProv.name} (${payload.model}) se story script & scenes ban rahe hain...`
    );

    try {
      const res = await apiJson('/api/studio/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (state.attachedAudioFile) {
        setStatusLog($('promptStatusLog'), '2/2 Attached audio sync ho raha hai...');
        const fd = new FormData();
        fd.append('file', state.attachedAudioFile);
        await apiJson(`/api/studio/runs/${res.run_id}/audio`, { method: 'POST', body: fd });
      }

      setStatusLog(
        $('promptStatusLog'),
        `✓ Video Ready (${res.duration}s • ${res.clips_count} scenes). Right side mein preview aur download karein!`,
        'ok'
      );
      loadPreviewRun(res);
      await loadRunsHistory();
    } catch (err) {
      setStatusLog($('promptStatusLog'), `Error: ${err.message}`, 'error');
    } finally {
      $('generateVideoBtn').disabled = false;
      $('runBaseTemplateBtn').disabled = false;
    }
  }

  $('generateVideoBtn').onclick = () => runGeneration(false);
  $('runBaseTemplateBtn').onclick = () => runGeneration(true);

  $('storyPromptInput').addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      runGeneration(false);
    }
  });

  async function loadRunsHistory() {
    try {
      const data = await apiJson('/api/studio/runs');
      state.runs = data.runs || [];
      $('runsCountLabel').textContent = `${state.runs.length} videos`;
      const list = $('runsList');
      if (!state.runs.length) {
        list.innerHTML = '<span style="font-size:11.5px; color:#64748b;">No generated videos yet.</span>';
        return;
      }
      list.innerHTML = '';
      state.runs.forEach(r => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `run-item${r.run_id === state.activeRunId ? ' active' : ''}`;
        btn.innerHTML = `
          <span class="run-item-title">${escapeText(r.title)}</span>
          <span class="run-item-meta">${r.duration}s • ${escapeText(r.provider)}</span>
        `;
        btn.onclick = () => loadPreviewRun(r);
        list.appendChild(btn);
      });
    } catch {}
  }

  function escapeText(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  // =========================================================================
  // 4. RIGHT PREVIEW PANEL & MP4 DOWNLOAD CONTROLS
  // =========================================================================
  function setPreviewToolbarEnabled(enabled) {
    $('previewReplayBtn').disabled = !enabled;
    $('previewPlayPauseBtn').disabled = !enabled;
    $('previewEditorBtn').disabled = !enabled;
    $('previewDownload1080Btn').disabled = !enabled;
    $('previewDownload4kBtn').disabled = !enabled;
  }

  function loadPreviewRun(run) {
    state.activeRunId = run.run_id;
    $('previewTitle').textContent = run.title || 'Generated Story Video';
    $('previewMeta').textContent = `${run.duration || 0}s • 9:16 • ${run.model || run.provider || 'Studio'}`;
    $('emptyPreviewState').classList.add('hidden');
    $('exportBar').classList.add('hidden');

    const frame = $('previewFrame');
    frame.classList.remove('hidden');
    frame.src = run.preview_url || `/preview/${run.run_id}`;
    setPreviewToolbarEnabled(true);

    document.querySelectorAll('.run-item').forEach((el, idx) => {
      if (state.runs[idx]) {
        el.classList.toggle('active', state.runs[idx].run_id === run.run_id);
      }
    });
  }

  function sendToPreview(msg) {
    const frame = $('previewFrame');
    if (frame && frame.contentWindow) {
      frame.contentWindow.postMessage(msg, '*');
    }
  }

  $('previewReplayBtn').onclick = () => sendToPreview({ type: 'REPLAY' });
  $('previewPlayPauseBtn').onclick = () => sendToPreview({ type: 'TOGGLE_PAUSE' });
  $('previewEditorBtn').onclick = () => sendToPreview({ type: 'TOGGLE_EDITOR' });
  $('previewDownload1080Btn').onclick = () => {
    $('exportBar').classList.remove('hidden');
    $('exportBarText').textContent = 'Starting 1080p MP4 export...';
    $('exportBarFill').style.width = '3%';
    sendToPreview({ type: 'EXPORT_MP4', quality: '1080p' });
  };
  $('previewDownload4kBtn').onclick = () => {
    $('exportBar').classList.remove('hidden');
    $('exportBarText').textContent = 'Starting 4K MP4 export...';
    $('exportBarFill').style.width = '3%';
    sendToPreview({ type: 'EXPORT_MP4', quality: '4k' });
  };

  window.addEventListener('message', e => {
    const msg = e.data;
    if (!msg || msg.source !== 'zuppo-studio-preview') return;
    if (msg.type === 'EXPORT_PROGRESS') {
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

  checkAuthAndBoot();
})();
