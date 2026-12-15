/**
 * Zuppo AI Video Studio — Frontend Controller
 * Real Google OAuth Login -> Unified Prompt & Model Dropdown Composer -> Live Preview & MP4 Only
 */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);

  const state = {
    user: null,
    googleOAuthConfigured: false,
    redirectUri: '',
    providers: [],
    selectedProvider: 'gemini',
    selectedModel: 'gemini-2.5-flash',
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

      if (auth.authenticated && auth.user) {
        await enterStudioWorkspace(auth.user);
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
    $('studioView').classList.remove('hidden');

    if ($('userDisplayName')) $('userDisplayName').textContent = user.name || 'Google User';
    $('userDisplayEmail').textContent = user.email || user.name || 'Google Account';
    const avatarEl = $('userAvatar');
    if (user.picture) {
      avatarEl.innerHTML = `<img src="${user.picture}" alt="Avatar" />`;
    } else {
      avatarEl.textContent = (user.name || user.email || 'M').trim().charAt(0).toUpperCase();
    }

    await Promise.all([loadModelCatalog(), loadRunsHistory()]);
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
        opt.textContent = `${p.connected ? '✦ ' : '🔒 '}${p.badge}: ${m}`;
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
      ? 'Google OAuth se Gemini direct connect hota hai. Agar aapke Google Cloud project mein Generative Language API on nahi hai toh optional Gemini API key bhi daal sakte hain.'
      : `${p.name} connect karne ke liye API key daalein (agar server par pehle se set nahi hai).`;

    $('modalBaseUrlWrap').classList.toggle('hidden', !p.supports_custom_base_url);
    $('modalBaseUrlInput').value = p.base_url || p.default_base_url || '';
    $('modalKeyHint').textContent = p.key_hint ? `(${p.key_hint})` : '';
    $('modalApiKeyInput').value = '';
    $('modalApiKeyInput').placeholder = p.key_placeholder || 'Paste API key...';
    $('modalDisconnectBtn').classList.toggle('hidden', !(p.connected && p.source === 'saved'));
    $('modalModelStatus').classList.add('hidden');
  }

  $('openModelSettingsBtn').onclick = () => {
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
  // 3. STORY PROMPT -> VIDEO GENERATION & HIDDEN ENGINE EXECUTION
  // =========================================================================
  $('samplePromptSelect').onchange = () => {
    const key = $('samplePromptSelect').value;
    if (key && SAMPLE_PROMPTS[key]) {
      $('storyPromptInput').value = SAMPLE_PROMPTS[key];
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
      $('attachAudioBtn').textContent = '🎵 ✓';
      $('attachAudioBtn').title = `Attached: ${f.name}`;
    }
  };

  async function runGeneration(useBaseTemplate = false) {
    const prompt = $('storyPromptInput').value.trim();
    if (!useBaseTemplate && prompt.length < 4) {
      setStatusLog($('promptStatusLog'), 'Pehle apni story ya video prompt likhein.', 'error');
      $('storyPromptInput').focus();
      return;
    }

    const { provider, model } = getActiveModelPayload();
    const activeProv = state.providers.find(x => x.id === provider);
    if (!useBaseTemplate && (!activeProv || !activeProv.connected)) {
      if (provider === 'gemini') {
        setStatusLog(
          $('promptStatusLog'),
          'Gemini ko aapke Google account permission se connect karne ke liye ek baar Logout karke dubara Continue with Google karein (Allow dabakar).',
          'error'
        );
      } else {
        setStatusLog(
          $('promptStatusLog'),
          `${activeProv ? activeProv.name : provider} connected nahi hai — ⚙ click karke connect karein.`,
          'error'
        );
      }
      return;
    }

    const durVal = $('storyDurationSelect').value;
    const payload = {
      prompt,
      provider,
      model,
      lang: $('storyLangSelect').value,
      aspect_ratio: $('storyAspectSelect').value,
      target_duration: durVal ? parseFloat(durVal) : null,
      handle: $('storyHandleInput').value.trim() || '@zuppo.ai4',
      use_base_template: useBaseTemplate
    };

    $('generateVideoBtn').disabled = true;
    $('runBaseTemplateBtn').disabled = true;
    setStatusLog(
      $('promptStatusLog'),
      useBaseTemplate
        ? 'Loading base story video preview...'
        : `Generating video script via ${activeProv.badge} (${model})...`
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
  // 4. RIGHT PREVIEW PANEL & MP4 DOWNLOAD CONTROLS
  // =========================================================================
  function setPreviewToolbarEnabled(enabled) {
    $('previewAspectSelect').disabled = !enabled;
    $('previewReplayBtn').disabled = !enabled;
    $('previewPlayPauseBtn').disabled = !enabled;
    $('previewEditorBtn').disabled = !enabled;
    $('previewDownload1080Btn').disabled = !enabled;
    $('previewDownload4kBtn').disabled = !enabled;
  }

  function loadPreviewRun(run) {
    state.activeRunId = run.run_id;
    const ratio = run.aspect_ratio || $('storyAspectSelect').value || '9:16';
    $('previewTitle').textContent = run.title || 'Video';
    $('previewTitle').classList.remove('hidden');
    $('previewMeta').textContent = `${run.duration || 0}s`;
    $('previewMeta').classList.remove('hidden');
    $('previewAspectSelect').value = ratio;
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

  $('previewAspectSelect').onchange = () => {
    const ratio = $('previewAspectSelect').value;
    sendToPreview({ type: 'SET_ASPECT', aspectRatio: ratio });
  };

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
    if (msg.type === 'ASPECT_CHANGED' && msg.aspectRatio) {
      $('previewAspectSelect').value = msg.aspectRatio;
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
      }
      if (res.audio_mp3_url) {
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
      } else {
        setStatusLog($('extractStatusLog'), `✓ Ready: "${res.title}" (${res.duration}s) — Video, Audio aur Story teeno alag download kar sakte hain.`, 'ok');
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
      $('urlExtractorModal').classList.add('hidden');
      setStatusLog($('promptStatusLog'), '✓ Extracted story prompt mein aa gayi hai — ab format chunkar → dabayein!', 'ok');
    }
  };

  checkAuthAndBoot();
})();
