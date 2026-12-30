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
    modeOverride: null,
    mode: 'auto',
    hasActiveVideo: false,
    canUndo: false,
    canRedo: false,
    selectedClipUid: '',
    playheadSec: 0,
    attachedAudioFile: null,
    attachedMediaRefs: [],
    selectedCharacters: [],
    charAutoMatch: true,
    customCharacters: [],
    videoCharacters: [],
    activeCharCategory: 'all',
    editingCustomCharId: null,
    plan: 'free',
    styleAccess: ['2d_classic', 'classic_2d'],
    styleTier: '2d_classic',
    quota: null,
    activeRunId: null,
    activeVideoTitle: '',
    lastGeneratedStory: '',
    lastGeneratedPrompt: '',
    lastCheckpointRunId: '',
    isGenerating: false,
    isChatting: false,
    chatHistory: [],
    chatUiMessages: [],
    activeChatId: '',
    activeChatCreatedAt: 0,
    recentChats: [],
    currentJobId: '',
    abortController: null,
    cancelledJobIds: new Set(),
    runs: [],
    adminLinks: [],
    userLinks: [],
    onboardingShownThisSession: false
  };
  let toastTimerId = null;
  let gateObserver = null;
  let gateWatchdogId = null;
  let silentRetryTimer = null;

  const SESSION_META_KEY = 'zuppo_user_session_meta_v1';

  const SAMPLE_PROMPTS = {
    horror3dPbr: 'Render a stylized 3D CGI horror courtyard scene at 24fps using helpers.render3DPBRHorrorScene and helpers.drawHorrorSubtitleHUD: weathered taupe brick haveli upper wall, slate-teal lower concrete wainscoting, open cobalt blue double doors with dark rivets revealing cool misty depth, recessed louvered windows, two flickering pale-yellow doorframe lanterns, swaying mustard & burgundy catenary garlands, and three stiffly standing wide-eyed veiled women (navy indigo outer, royal plum center) with fluted pleated gowns, neck cowls, striped shoulder ribbons, and gold wrist cuffs under multi-layer diagonal rain with "On that dark rainy night, three mysterious shadows" HUD subtitles.',
    woodcutter: 'A poor woodcutter was cutting trees near a river in the forest when his axe accidentally slipped into the deep water. Seeing his honesty, a river spirit appeared and gifted him a golden axe. Joyfully, he returned home.',
    teaStall: 'Two goofy friends opened a roadside tea and snack stall. On opening day, the crowd grew so huge that one accidentally mixed salt into the tea! Instead of getting angry, the customer burst out laughing at their hilarious apology.',
    twoFriends: 'Two friends were walking through a dense forest when a giant bear suddenly appeared. One climbed a tree while the other lay still on the ground holding his breath. The bear sniffed him and walked away. Moral: A true friend never abandons you in danger.'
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

    const needsReauth = isToast && mode === 'error' && (
      /invalid_grant|needs_google_reauth|reconnect google/i.test(str) ||
      (/oauth.*(expire|revok|unauth)/i.test(str) && !/api[ _-]?key|x-goog-api-key|403/i.test(str))
    );
    if (needsReauth) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-reconnect-btn';
      btn.textContent = '🔄 Reconnect Google';
      btn.onclick = ev => {
        ev.stopPropagation();
        savePromptDraft();
        window.location.href = '/api/auth/google/login?redirect=1&reconsent=1';
      };
      el.appendChild(btn);
    }

    const effectiveAutoMs = (needsReauth || (isToast && state.lastCheckpointRunId && mode === 'error'))
      ? 22000
      : (autoHideMs > 0 ? autoHideMs : (isToast && (mode === 'ok' || mode === 'error' || mode === 'warn') ? (mode === 'ok' ? 4500 : 10000) : 0));
    if (isToast && effectiveAutoMs > 0) {
      toastTimerId = setTimeout(() => {
        el.classList.add('hidden');
      }, effectiveAutoMs);
    }
  }

  function savePromptDraft() {
    try { localStorage.removeItem('zuppo_prompt_draft'); } catch {}
  }

  function autoResizeTextarea(ta, minH = 44, maxH = 150) {
    if (!ta) return;
    ta.style.height = 'auto';
    const nextH = Math.max(minH, Math.min(maxH, ta.scrollHeight));
    ta.style.height = `${nextH}px`;
    ta.style.overflowY = ta.scrollHeight > maxH ? 'auto' : 'hidden';
  }

  function autoResizePrompt() {
    autoResizeTextarea($('storyPromptInput'), 44, 130);
  }

  // =========================================================================
  // 0B. GEMINI-STYLE AI CHAT (REAL LLM + LIVE STATUS + RECOMMENDATIONS)
  // =========================================================================
  function appendInlineRichNodes(parent, line) {
    const tokens = String(line || '').split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
    tokens.forEach(tok => {
      if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
        const b = document.createElement('strong');
        b.textContent = tok.slice(2, -2);
        parent.appendChild(b);
      } else if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
        const c = document.createElement('code');
        c.textContent = tok.slice(1, -1);
        parent.appendChild(c);
      } else if (tok) {
        parent.appendChild(document.createTextNode(tok));
      }
    });
  }

  function renderRichMarkdownInto(container, rawText) {
    const lines = String(rawText || '').replace(/\r\n/g, '\n').split('\n');
    let listEl = null;
    let listTag = '';
    const flushList = () => {
      if (listEl) {
        container.appendChild(listEl);
        listEl = null;
        listTag = '';
      }
    };
    lines.forEach(rawLn => {
      const ln = rawLn.trim();
      if (!ln) {
        flushList();
        return;
      }
      const hMatch = ln.match(/^#{1,4}\s+(.+)$/);
      if (hMatch) {
        flushList();
        const h = document.createElement('h3');
        appendInlineRichNodes(h, hMatch[1]);
        container.appendChild(h);
        return;
      }
      const olMatch = ln.match(/^\d+[.)]\s+(.+)$/);
      if (olMatch) {
        if (listTag !== 'ol') {
          flushList();
          listEl = document.createElement('ol');
          listTag = 'ol';
        }
        const li = document.createElement('li');
        appendInlineRichNodes(li, olMatch[1]);
        listEl.appendChild(li);
        return;
      }
      const ulMatch = ln.match(/^[-*•]\s+(.+)$/);
      if (ulMatch) {
        if (listTag !== 'ul') {
          flushList();
          listEl = document.createElement('ul');
          listTag = 'ul';
        }
        const li = document.createElement('li');
        appendInlineRichNodes(li, ulMatch[1]);
        listEl.appendChild(li);
        return;
      }
      flushList();
      const p = document.createElement('p');
      appendInlineRichNodes(p, ln);
      container.appendChild(p);
    });
    flushList();
  }

  function scrollAiFeedToBottom() {
    const feed = $('aiDirectorFeed');
    if (feed) feed.scrollTop = feed.scrollHeight;
  }

  function clearEmptyGreetingIfAny() {
    const feed = $('aiDirectorFeed');
    if (!feed) return;
    const emptyEl = feed.querySelector('.ai-empty-greet');
    if (emptyEl) emptyEl.remove();
  }

  function formatElapsedCompact(ms) {
    const totalSec = Math.max(1, Math.round(ms / 1000));
    if (totalSec < 60) return `${totalSec}s`;
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return secs ? `${mins}m ${secs}s` : `${mins}m`;
  }

  function appendUserChatBubble(text, attachments = [], skipPersist = false) {
    const feed = $('aiDirectorFeed');
    if (!feed) return null;
    clearEmptyGreetingIfAny();
    const msg = document.createElement('div');
    msg.className = 'ai-msg is-user';
    if (Array.isArray(attachments) && attachments.length) {
      const attWrap = document.createElement('div');
      attWrap.className = 'ai-user-attachments';
      attachments.forEach(item => {
        if (!item) return;
        const pill = document.createElement('div');
        pill.className = 'ai-user-att-pill';
        if (item.thumbUrl) {
          const img = document.createElement('img');
          img.src = item.thumbUrl;
          img.alt = item.name || 'media';
          pill.appendChild(img);
        } else {
          const ico = document.createElement('span');
          ico.textContent = item.kind === 'video' ? '🎬' : '🖼';
          pill.appendChild(ico);
        }
        const lbl = document.createElement('span');
        lbl.textContent = item.name || (item.kind === 'video' ? 'Video' : 'Image');
        pill.appendChild(lbl);
        attWrap.appendChild(pill);
      });
      msg.appendChild(attWrap);
    }
    const body = document.createElement('div');
    body.className = 'ai-msg-body';
    body.textContent = String(text || '');
    msg.appendChild(body);
    feed.appendChild(msg);
    scrollAiFeedToBottom();
    if (!skipPersist && text) {
      const attClean = Array.isArray(attachments)
        ? attachments.filter(Boolean).map(a => ({ name: a.name || '', kind: a.kind || 'image', ref_id: a.ref_id || '' }))
        : [];
      recordUiChatEntry({ kind: 'user', text: String(text), attachments: attClean, ts: Date.now() });
    }
    return msg;
  }

  function renderRecommendationChips(recommendations) {
    if (!Array.isArray(recommendations) || !recommendations.length) return null;
    const wrap = document.createElement('div');
    const row = document.createElement('div');
    row.className = 'ai-rec-chips';
    recommendations.forEach(rec => {
      if (!rec || !rec.label) return;
      const btn = document.createElement('button');
      btn.type = 'button';
      const kind = String(rec.kind || 'chat');
      btn.className = `ai-rec-chip${kind === 'edit' ? ' is-edit' : (kind === 'new' ? ' is-new' : '')}`;
      btn.textContent = rec.label;
      btn.title = rec.prompt || rec.story || rec.label;
      btn.onclick = () => {
        if (state.isGenerating || state.isChatting) return;
        if (kind === 'new') {
          const combined = [rec.story, rec.prompt].filter(Boolean).join('\n\n');
          if ($('storyPromptInput')) $('storyPromptInput').value = combined;
          state.modeOverride = 'new';
          updateDetectedIntentUI();
          autoResizePrompt();
          runGeneration();
        } else if (kind === 'edit' && state.hasActiveVideo && state.activeRunId) {
          if ($('storyPromptInput')) $('storyPromptInput').value = rec.prompt || '';
          state.modeOverride = 'edit';
          updateDetectedIntentUI();
          autoResizePrompt();
          runGeneration();
        } else {
          sendAiChatMessage(rec.prompt || rec.label);
        }
      };
      row.appendChild(btn);
    });
    if (!row.childElementCount) return null;
    wrap.appendChild(row);
    return wrap;
  }

  function appendAiChatBubble({ metaLabel = 'Gemini', text = '', scenes = null, recommendations = null, skipPersist = false } = {}) {
    const feed = $('aiDirectorFeed');
    if (!feed) return null;
    clearEmptyGreetingIfAny();
    const msg = document.createElement('div');
    msg.className = 'ai-msg is-ai';

    if (metaLabel) {
      const meta = document.createElement('div');
      meta.className = 'ai-msg-meta';
      meta.textContent = metaLabel;
      msg.appendChild(meta);
    }

    if (text) {
      const body = document.createElement('div');
      body.className = 'ai-msg-body';
      renderRichMarkdownInto(body, text);
      msg.appendChild(body);
    }

    if (Array.isArray(scenes) && scenes.length) {
      const scBox = document.createElement('div');
      scBox.className = 'ai-scene-list';
      scenes.slice(0, 10).forEach((c, idx) => {
        const line = document.createElement('div');
        const dur = Number(c.srcDuration || c.duration || 0).toFixed(1);
        line.textContent = `${idx + 1}. ${c.title || c.sceneType || 'Scene'} (${dur}s)`;
        scBox.appendChild(line);
      });
      msg.appendChild(scBox);
    }

    const recNode = renderRecommendationChips(recommendations);
    if (recNode) msg.appendChild(recNode);

    feed.appendChild(msg);
    scrollAiFeedToBottom();
    if (!skipPersist && text && !/Thinking\.\.\./i.test(metaLabel || '')) {
      const cleanScenes = Array.isArray(scenes)
        ? scenes.slice(0, 12).map(s => ({ title: s.title || s.sceneType || 'Scene', sceneType: s.sceneType || '', duration: Number(s.srcDuration || s.duration || 0) }))
        : null;
      recordUiChatEntry({
        kind: 'ai',
        metaLabel: metaLabel || '',
        text: String(text),
        scenes: cleanScenes,
        recommendations: Array.isArray(recommendations) ? recommendations.slice(0, 6) : null,
        ts: Date.now()
      });
    }
    return msg;
  }

  const LIVE_STAGE_ORDER = [
    { key: 'plan', label: 'Planning scenes & storyline' },
    { key: 'characters', label: 'Designing characters & locations' },
    { key: 'render', label: 'Rendering animated scenes & timeline' },
    { key: 'verify', label: 'Verifying visuals & transitions' },
    { key: 'finalize', label: 'Finalizing subtitles & audio' }
  ];

  function getReadableModelLabel(overrideName = null) {
    if (overrideName && String(overrideName).trim()) {
      return String(overrideName).trim();
    }
    const provId = state.selectedProvider || 'gemini';
    const rawModel = String(state.selectedModel || '').trim();
    const provObj = (state.providers || []).find(p => p.id === provId);
    if (provId === 'zuppo_local') return 'Zuppo Engine';
    if (rawModel) return rawModel;
    return provObj?.name || provId.toUpperCase();
  }

  function updateSidebarModelLabel(overrideName = null) {
    const el = $('sidebarActiveModelLabel');
    if (!el) return;
    const lbl = getReadableModelLabel(overrideName);
    el.textContent = lbl;
    el.title = lbl;
  }

  function setHeaderVideoTitle(rawTitle = '') {
    const clean = String(rawTitle || '').trim();
    state.activeVideoTitle = clean;
    const wrap = $('headerVideoTitleWrap');
    const titleEl = $('headerVideoTitle');
    if (!wrap || !titleEl) return;
    if (clean) {
      titleEl.textContent = clean;
      titleEl.title = clean;
      wrap.classList.remove('hidden');
    } else {
      titleEl.textContent = '';
      wrap.classList.add('hidden');
    }
  }

  function createLiveGenerationCard(effMode, initText) {
    const feed = $('aiDirectorFeed');
    if (!feed) return null;
    clearEmptyGreetingIfAny();
    const startedAt = Date.now();
    const { model, provider } = getActiveModelPayload();
    const provLabel = provider === 'zuppo_local' ? 'Zuppo Engine' : (model || provider || 'Gemini');
    updateSidebarModelLabel(provLabel);

    const msg = document.createElement('div');
    msg.className = 'ai-msg is-ai';

    const meta = document.createElement('div');
    meta.className = 'ai-msg-meta';
    meta.textContent = `${provLabel} • Working...`;

    const details = document.createElement('details');
    details.className = 'ai-worked-details';
    details.open = true;
    const summary = document.createElement('summary');
    summary.textContent = `⏱ ${initText || 'Working...'} (2%) ⌄`;
    details.appendChild(summary);

    const stepsWrap = document.createElement('div');
    stepsWrap.className = 'ai-live-steps';
    const stepEls = {};
    LIVE_STAGE_ORDER.forEach((st, idx) => {
      const row = document.createElement('div');
      row.className = `ai-step-row${idx === 0 ? ' is-active' : ''}`;
      row.textContent = `${idx === 0 ? '⟳' : '○'} ${st.label}`;
      stepsWrap.appendChild(row);
      stepEls[st.key] = { el: row, label: st.label };
    });
    details.appendChild(stepsWrap);

    msg.append(meta, details);
    feed.appendChild(msg);
    scrollAiFeedToBottom();
    return { msg, meta, details, summary, stepEls, startedAt, provLabel };
  }

  function updateLiveGenerationCard(card, { pct = null, stage = '', message = '', done = false, error = '' } = {}) {
    if (!card) return;
    const elapsedStr = formatElapsedCompact(Date.now() - card.startedAt);

    const normStage = stage === 'repair' ? 'verify' : stage;
    const activeIdx = LIVE_STAGE_ORDER.findIndex(s => s.key === normStage);
    LIVE_STAGE_ORDER.forEach((s, idx) => {
      const item = card.stepEls[s.key];
      if (!item) return;
      item.el.classList.remove('is-active', 'is-done', 'is-error');
      if (done) {
        item.el.classList.add('is-done');
        item.el.textContent = `✓ ${item.label}`;
      } else if (error && idx === Math.max(0, activeIdx)) {
        item.el.classList.add('is-error');
        item.el.textContent = `✕ ${item.label}`;
      } else if (activeIdx >= 0 && idx < activeIdx) {
        item.el.classList.add('is-done');
        item.el.textContent = `✓ ${item.label}`;
      } else if (activeIdx >= 0 && idx === activeIdx) {
        item.el.classList.add('is-active');
        item.el.textContent = `⟳ ${item.label}`;
      } else {
        item.el.textContent = `○ ${item.label}`;
      }
    });
    if (done) {
      card.meta.textContent = `${card.provLabel} • Ran for ${elapsedStr}`;
      card.summary.textContent = `🕒 Worked for ${elapsedStr} ⌄`;
      card.details.open = false;
    } else if (error) {
      card.meta.textContent = `${card.provLabel} • Stopped after ${elapsedStr}`;
      card.summary.textContent = `⚠ ${error} ⌄`;
    } else {
      const pctTxt = typeof pct === 'number' ? ` (${Math.round(pct)}%)` : '';
      card.summary.textContent = `⏱ ${message || 'Working...'}${pctTxt} ⌄`;
    }
    scrollAiFeedToBottom();
  }

  const CHAT_RETENTION_DAYS = 14;
  const CHAT_RETENTION_MS = CHAT_RETENTION_DAYS * 24 * 60 * 60 * 1000;

  function _chatStorageUserKey() {
    const em = (state.user?.email || 'default').trim().toLowerCase().replace(/[^a-z0-9_.@-]/g, '_');
    return em || 'default';
  }

  function _recentChatsKey() {
    return `zuppo_recent_chats_v1_${_chatStorageUserKey()}`;
  }

  function _activeChatIdKey() {
    return `zuppo_active_chat_id_v1_${_chatStorageUserKey()}`;
  }

  function makeNewChatId() {
    return 'chat_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function pruneExpiredChats(list) {
    const now = Date.now();
    return (Array.isArray(list) ? list : [])
      .filter(c => c && c.chat_id && (now - Number(c.updated_at_ms || c.created_at_ms || now)) <= CHAT_RETENTION_MS)
      .sort((a, b) => Number(b.updated_at_ms || 0) - Number(a.updated_at_ms || 0))
      .slice(0, 80);
  }

  function saveRecentChatsLocal(chats) {
    const pruned = pruneExpiredChats(chats);
    state.recentChats = pruned;
    try {
      localStorage.setItem(_recentChatsKey(), JSON.stringify(pruned));
      if (state.activeChatId) localStorage.setItem(_activeChatIdKey(), state.activeChatId);
    } catch {}
    renderRecentChatsPanel();
    return pruned;
  }

  function loadRecentChatsLocal() {
    try {
      const raw = localStorage.getItem(_recentChatsKey());
      const parsed = raw ? JSON.parse(raw) : [];
      state.recentChats = pruneExpiredChats(parsed);
      return state.recentChats;
    } catch {
      state.recentChats = [];
      return [];
    }
  }

  function deriveChatTitle(msgs, fallback = 'New Chat') {
    const firstUser = (msgs || []).find(m => m && m.kind === 'user' && String(m.text || '').trim());
    const txt = firstUser ? String(firstUser.text).trim() : String(state.activeVideoTitle || fallback || 'New Chat').trim();
    return txt.replace(/\s+/g, ' ').slice(0, 56) || 'New Chat';
  }

  function formatRecentAge(ms) {
    const d = new Date(Number(ms) || Date.now());
    const diffMs = Math.max(0, Date.now() - d.getTime());
    const daysOld = Math.floor(diffMs / 86400000);
    const daysLeft = Math.max(1, CHAT_RETENTION_DAYS - daysOld);
    const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (daysOld === 0) return `Today • ${timeStr} • ${daysLeft}d left`;
    if (daysOld === 1) return `Yesterday • ${timeStr} • ${daysLeft}d left`;
    return `${daysOld}d ago • ${daysLeft}d left`;
  }

  function syncChatToServerAsync(chatEntry) {
    if (!state.user || !state.accessVerified || !chatEntry || !chatEntry.chat_id) return;
    fetch('/api/studio/chats', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(chatEntry)
    }).catch(() => {});
  }

  function saveCurrentChatSession(syncServer = true) {
    if (!state.chatUiMessages.length) return null;
    if (!state.activeChatId) state.activeChatId = makeNewChatId();
    if (!state.activeChatCreatedAt) state.activeChatCreatedAt = Date.now();
    const entry = {
      chat_id: state.activeChatId,
      title: deriveChatTitle(state.chatUiMessages),
      messages: state.chatUiMessages.slice(-60),
      active_run_id: (state.hasActiveVideo && state.activeRunId) ? state.activeRunId : null,
      created_at_ms: state.activeChatCreatedAt,
      updated_at_ms: Date.now()
    };
    const rest = (state.recentChats || []).filter(c => c.chat_id !== entry.chat_id);
    saveRecentChatsLocal([entry, ...rest]);
    if (syncServer) syncChatToServerAsync(entry);
    return entry;
  }

  function recordUiChatEntry(entry) {
    if (!entry) return;
    if (!state.activeChatId) {
      state.activeChatId = makeNewChatId();
      state.activeChatCreatedAt = Date.now();
    }
    state.chatUiMessages.push(entry);
    if (state.chatUiMessages.length > 60) state.chatUiMessages = state.chatUiMessages.slice(-60);
    saveCurrentChatSession(true);
  }

  function restoreChatSession(chatObj) {
    if (!chatObj) return;
    if (state.activeChatId !== chatObj.chat_id && state.chatUiMessages.length) {
      saveCurrentChatSession(true);
    }
    state.activeChatId = chatObj.chat_id;
    state.activeChatCreatedAt = Number(chatObj.created_at_ms || Date.now());
    state.chatUiMessages = Array.isArray(chatObj.messages) ? chatObj.messages.slice(-60) : [];
    state.chatHistory = state.chatUiMessages
      .filter(m => m && m.text)
      .map(m => ({ role: m.kind === 'user' ? 'user' : 'assistant', text: m.text }))
      .slice(-20);
    try { localStorage.setItem(_activeChatIdKey(), state.activeChatId); } catch {}

    const feed = $('aiDirectorFeed');
    if (feed) feed.innerHTML = '';
    if (!state.chatUiMessages.length) {
      resetAiDirectorFeed(false, false);
    } else {
      state.chatUiMessages.forEach(m => {
        if (m.kind === 'user') {
          appendUserChatBubble(m.text, m.attachments || [], true);
        } else {
          appendAiChatBubble({
            metaLabel: m.metaLabel || '',
            text: m.text || '',
            scenes: m.scenes || null,
            recommendations: m.recommendations || null,
            skipPersist: true
          });
        }
      });
    }
    if (chatObj.active_run_id && Array.isArray(state.runs)) {
      const matched = state.runs.find(r => r.run_id === chatObj.active_run_id);
      if (matched && state.activeRunId !== matched.run_id) {
        loadPreviewRun(matched);
      }
    }
    renderRecentChatsPanel();
  }

  function renderRecentChatsPanel() {
    const list = $('recentChatsList');
    const badge = $('recentChatsCountBadge');
    const items = pruneExpiredChats(state.recentChats || []);
    if (badge) badge.textContent = String(items.length);
    if (!list) return;
    list.innerHTML = '';
    if (!items.length) {
      const emp = document.createElement('div');
      emp.className = 'recent-empty-note';
      emp.textContent = 'No recent chats yet. Starting a New Chat saves your conversation here for 14 days.';
      list.appendChild(emp);
      return;
    }
    items.forEach(c => {
      const row = document.createElement('div');
      row.className = `recent-chat-item${c.chat_id === state.activeChatId ? ' is-active' : ''}`;
      const main = document.createElement('div');
      main.className = 'recent-chat-main';
      const title = document.createElement('div');
      title.className = 'recent-chat-name';
      title.textContent = c.title || 'Untitled Chat';
      const meta = document.createElement('div');
      meta.className = 'recent-chat-meta';
      const msgCount = Array.isArray(c.messages) ? c.messages.length : 0;
      meta.textContent = `${formatRecentAge(c.updated_at_ms || c.created_at_ms)} • ${msgCount} msg${msgCount === 1 ? '' : 's'}${c.active_run_id ? ' • 🎬' : ''}`;
      main.appendChild(title);
      main.appendChild(meta);
      main.onclick = () => {
        restoreChatSession(c);
        $('recentChatsPanel')?.classList.add('hidden');
        $('toggleRecentChatsBtn')?.classList.remove('active');
      };

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'recent-chat-del';
      del.title = 'Delete this chat from Recent';
      del.innerHTML = '&times;';
      del.onclick = ev => {
        ev.stopPropagation();
        const remaining = (state.recentChats || []).filter(x => x.chat_id !== c.chat_id);
        saveRecentChatsLocal(remaining);
        if (state.user && state.accessVerified) {
          fetch(`/api/studio/chats/${encodeURIComponent(c.chat_id)}`, { method: 'DELETE' }).catch(() => {});
        }
        if (state.activeChatId === c.chat_id) {
          state.activeChatId = makeNewChatId();
          state.activeChatCreatedAt = Date.now();
          state.chatUiMessages = [];
          state.chatHistory = [];
          resetAiDirectorFeed(false, false);
        }
      };

      row.appendChild(main);
      row.appendChild(del);
      list.appendChild(row);
    });
  }

  async function initPersistentRecentChats() {
    const localList = loadRecentChatsLocal();
    let mergedMap = new Map();
    localList.forEach(c => mergedMap.set(c.chat_id, c));
    try {
      const serverData = await apiJson('/api/studio/chats');
      const serverChats = Array.isArray(serverData.chats) ? serverData.chats : [];
      serverChats.forEach(sc => {
        if (!sc || !sc.chat_id) return;
        const prev = mergedMap.get(sc.chat_id);
        if (!prev || Number(sc.updated_at_ms || 0) >= Number(prev.updated_at_ms || 0)) {
          mergedMap.set(sc.chat_id, sc);
        }
      });
    } catch {}
    const merged = saveRecentChatsLocal(Array.from(mergedMap.values()));
    let savedActiveId = '';
    try { savedActiveId = localStorage.getItem(_activeChatIdKey()) || ''; } catch {}
    const target = merged.find(c => c.chat_id === savedActiveId) || merged[0] || null;
    if (target && Array.isArray(target.messages) && target.messages.length) {
      restoreChatSession(target);
    } else if (!state.activeChatId) {
      state.activeChatId = makeNewChatId();
      state.activeChatCreatedAt = Date.now();
    }
  }

  function resetAiDirectorFeed(clearComposerInput = false, savePreviousFirst = false) {
    if (savePreviousFirst && state.chatUiMessages.length) {
      saveCurrentChatSession(true);
    }
    state.chatHistory = [];
    state.chatUiMessages = [];
    state.activeChatId = makeNewChatId();
    state.activeChatCreatedAt = Date.now();
    try { localStorage.setItem(_activeChatIdKey(), state.activeChatId); } catch {}
    if (clearComposerInput && $('storyPromptInput')) {
      $('storyPromptInput').value = '';
      state.modeOverride = null;
      updateDetectedIntentUI();
      autoResizePrompt();
      if (window.SlashCommandUI) window.SlashCommandUI.refreshComposerSlashBar();
    }
    const modelLbl = getReadableModelLabel();
    updateSidebarModelLabel(modelLbl);
    const feed = $('aiDirectorFeed');
    if (feed) {
      feed.innerHTML = '';
      const empty = document.createElement('div');
      empty.className = 'ai-empty-greet';
      empty.innerHTML = `<span style="font-size:18px;">✦</span><span>Ask ${modelLbl.replace(/</g, '&lt;')} anything, paste your story, or generate a video.</span>`;
      feed.appendChild(empty);
    }
    renderRecentChatsPanel();
  }

  const pendingUploadPromises = new Set();

  async function waitForPendingMediaUploads() {
    while (pendingUploadPromises.size > 0) {
      await Promise.allSettled(Array.from(pendingUploadPromises));
    }
  }

  async function sendAiChatMessage(customText = null) {
    if (state.isChatting || state.isGenerating) return;
    const promptEl = $('storyPromptInput');
    const rawFromInput = (promptEl?.value || '').trim();
    const msgText = (customText !== null ? String(customText) : rawFromInput).trim();
    if (!msgText && !state.attachedMediaRefs.length && !pendingUploadPromises.size) {
      promptEl?.focus();
      return;
    }

    state.isChatting = true;
    if ($('askAiChatBtn')) $('askAiChatBtn').disabled = true;
    if (pendingUploadPromises.size > 0) {
      setStatusLog($('promptStatusLog'), 'Finishing media upload before sending...', '', 2500);
      await waitForPendingMediaUploads();
    }

    const effectiveText = msgText || 'Please analyze the attached video/image.';
    const attachedSnap = state.attachedMediaRefs
      .filter(x => x && x.ref_id)
      .map(x => ({ ref_id: x.ref_id, kind: x.kind, name: x.name, thumbUrl: x.thumbUrl }));

    appendUserChatBubble(effectiveText, attachedSnap);
    state.chatHistory.push({ role: 'user', text: effectiveText });
    if (customText === null && promptEl) {
      promptEl.value = '';
      autoResizePrompt();
    }

    const startedAt = Date.now();
    const { provider, model } = getActiveModelPayload();
    const thinkingLabel = provider === 'zuppo_local' ? 'Zuppo Engine' : (model || provider || 'Gemini');
    const thinkingCard = appendAiChatBubble({ metaLabel: `${thinkingLabel} • Thinking...`, text: '', skipPersist: true });

    try {
      const res = await apiJson('/api/studio/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: effectiveText,
          provider,
          model,
          lang: $('storyLangSelect')?.value || 'english',
          story: '',
          prompt: customText === null ? '' : rawFromInput,
          active_run_id: state.hasActiveVideo && state.activeRunId ? state.activeRunId : null,
          reference_ids: attachedSnap.map(x => x.ref_id),
          history: state.chatHistory.slice(-10)
        })
      });
      if (thinkingCard) thinkingCard.remove();
      const reply = res.reply || '';
      const elapsedStr = formatElapsedCompact(Date.now() - startedAt);
      const usedName = res.model || res.provider || thinkingLabel;
      const visionNote = res.routed_for_vision ? ' (vision for attached media)' : '';
      state.chatHistory.push({ role: 'assistant', text: reply });
      if (state.chatHistory.length > 20) state.chatHistory = state.chatHistory.slice(-20);
      const aiCardEl = appendAiChatBubble({
        metaLabel: `${usedName}${visionNote} • Ran for ${elapsedStr}`,
        text: reply,
        recommendations: res.recommendations || []
      });
      attachInChatSlashAdvisory(aiCardEl, `${effectiveText}\n${reply}`);
    } catch (err) {
      if (thinkingCard) thinkingCard.remove();
      appendAiChatBubble({ metaLabel: `${thinkingLabel} • Error`, text: err.message });
    } finally {
      state.isChatting = false;
      if ($('askAiChatBtn')) $('askAiChatBtn').disabled = false;
    }
  }

  function attachInChatSlashAdvisory(bubbleEl, probeText, autoAppliedTags = null) {
    const Eng = window.SlashCommandEngine;
    if (!bubbleEl || !Eng || !String(probeText || '').trim()) return;
    const aspectRatio = $('storyAspectSelect')?.value || '9:16';
    const durNum = parseFloat($('storyDurationInput')?.value || '') || 0;
    const style = state.styleTier || '2d_classic';
    const ctx = { text: probeText, style, aspectRatio, duration: durNum, activeCommands: Eng.extractSlashCommands($('storyPromptInput')?.value || '') };
    const rec = Eng.analyzeOfflineRecommendations(ctx);
    const audit = Eng.auditMissingElements(ctx);
    const missing = audit.items.filter(it => !it.ok).slice(0, 4);

    const card = document.createElement('div');
    card.className = 'ai-slash-advisor-card';
    const hdr = document.createElement('div');
    hdr.className = 'ai-slash-advisor-hdr';
    hdr.innerHTML = autoAppliedTags && autoAppliedTags.length
      ? `<span>✨ Auto-Added to Video: ${autoAppliedTags.join(' ')}</span><span>${rec.detectedGenres[0] || ''}</span>`
      : `<span>⌘ Recommended /words (${rec.detectedGenres[0] || 'Story'})</span><span style="font-weight:500;opacity:0.85;">Click to add</span>`;
    card.appendChild(hdr);

    const pills = document.createElement('div');
    pills.className = 'ai-slash-pills';
    const suggestedCmds = [...(rec.coreLook || []).slice(0, 2), ...(rec.cameraMovement || []).slice(0, 2), ...(rec.editingPacing || []).slice(0, 1)];
    suggestedCmds.forEach(c => {
      if (!c || !c.cmd) return;
      const p = document.createElement('button');
      p.type = 'button';
      p.className = 'ai-slash-pill';
      p.textContent = `+ ${c.cmd}`;
      p.title = `${c.shortDesc}\n(${c.category})`;
      p.onclick = () => {
        if (window.SlashCommandUI) window.SlashCommandUI.insertCommand(c.cmd);
        p.textContent = `✓ ${c.cmd}`;
      };
      pills.appendChild(p);
    });

    missing.forEach(it => {
      const fp = document.createElement('button');
      fp.type = 'button';
      fp.className = 'ai-slash-pill is-fix';
      fp.textContent = it.fixLabel;
      fp.title = it.warn;
      fp.onclick = () => {
        const el = $('storyPromptInput');
        if (el) {
          const cur = (el.value || '').trim();
          el.value = cur ? `${cur} ${it.fixAddition}` : it.fixAddition;
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }
        fp.textContent = `✓ Added`;
      };
      pills.appendChild(fp);
    });

    if (!autoAppliedTags || !autoAppliedTags.length) {
      const applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = 'ai-slash-pill is-apply';
      applyBtn.textContent = '✨ Apply All & Generate Video';
      applyBtn.onclick = () => {
        if (state.isGenerating) return;
        const el = $('storyPromptInput');
        const packCmds = (rec.applyPack || []).map(x => x.cmd).join(' ');
        if (el) {
          const baseTxt = (el.value || '').trim() || probeText.split('\n')[0].slice(0, 600);
          el.value = `${baseTxt} ${packCmds}`.trim();
          el.dispatchEvent(new Event('input', { bubbles: true }));
        }
        state.modeOverride = 'new';
        updateDetectedIntentUI();
        runGeneration();
      };
      pills.appendChild(applyBtn);
    }

    card.appendChild(pills);
    bubbleEl.appendChild(card);
    scrollAiFeedToBottom();
  }

  function restorePromptDraft() {
    try { localStorage.removeItem('zuppo_prompt_draft'); } catch {}
    autoResizePrompt();
  }

  if ($('promptStatusLog')) {
    $('promptStatusLog').onclick = e => {
      if (e.target.tagName !== 'A' && !e.target.classList.contains('toast-reconnect-btn') && !e.target.classList.contains('toast-fallback-btn') && !e.target.classList.contains('toast-retry-btn')) {
        $('promptStatusLog').classList.add('hidden');
      }
    };
  }

  function updateHistoryButtonsUI() {
    if ($('undoEditBtn')) $('undoEditBtn').disabled = !state.canUndo;
    if ($('redoEditBtn')) $('redoEditBtn').disabled = !state.canRedo;
    if ($('railModeEditBtn')) {
      $('railModeEditBtn').title = state.hasActiveVideo && state.activeRunId
        ? 'Edit active video scenes, characters, or subtitles'
        : 'Generate or load a video first to unlock editing';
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

  function detectGenerationIntent() {
    if (state.modeOverride) return state.modeOverride;
    if (state.attachedMediaRefs.length > 0) return 'clone';
    const prompt = ($('storyPromptInput')?.value || '').trim();
    const lowP = prompt.toLowerCase();
    if (prompt.length < 180 && /\bclone\b|clone this|clone video|clone kr|clone kar|remake video|match attached|copy this video|exact same video|same to same|same background|same location|same dialogue|same dialouge|same animation|same video|sab same|copy krna|copy karna|same voice|same scene/.test(lowP)) {
      return 'clone';
    }
    if (state.hasActiveVideo && state.activeRunId) {
      const asksNew = /\b(new story|new video|brand new|create a story|different story|start over|story banao|kahani banao|story dedo|kahani dedo)\b/i.test(lowP);
      const isSubstantialNewStory = prompt.length >= 90 && prompt !== state.lastGeneratedPrompt && !/^(fix|change|replace|swap|update|edit)\b/i.test(lowP);
      if (asksNew || isSubstantialNewStory) return 'new';
      const asksEdit = /\b(change scene|in scene|scene \d+|clip \d+|fix scene|fix text|change background|add rain|make it faster|make it slower|speed up|slow down|yellow box|subtitle|give him|give her|put a|change character|replace character|swap character|improve|enhance|upgrade|polish|refine|make it|add |remove |3d|4d|horror|scary|blood|darker|better|longer|shorter|behtar)\b/i.test(lowP)
        || (/^(fix|change|replace|swap|update|edit|improve|enhance|add|remove|make|upgrade|polish)\b/i.test(lowP) && prompt.length < 220);
      if (asksEdit) return 'edit';
    }
    return 'new';
  }

  function updateDetectedIntentUI() {
    const detected = detectGenerationIntent();
    state.mode = detected;
    const badge = $('detectedIntentBadge');
    const overrideBtn = $('overrideNewModeBtn');
    const railNew = $('railModeNewBtn');
    const railEdit = $('railModeEditBtn');
    const railClone = $('railModeCloneBtn');

    if (badge) {
      badge.classList.remove('is-edit', 'is-clone');
      if (detected === 'edit') {
        badge.textContent = state.modeOverride === 'edit' ? 'Mode: Edit Current' : 'Auto: Edit Current';
        badge.classList.add('is-edit');
      } else if (detected === 'clone') {
        badge.textContent = state.modeOverride === 'clone' ? 'Mode: Clone Video' : 'Auto: Clone Video';
        badge.classList.add('is-clone');
      } else {
        badge.textContent = state.modeOverride === 'new' ? 'Mode: New Story' : 'Auto: New Story';
      }
    }
    if (overrideBtn) {
      overrideBtn.classList.toggle('hidden', detected !== 'edit' || !state.hasActiveVideo);
    }
    if (railNew) railNew.classList.toggle('active', detected === 'new');
    if (railEdit) railEdit.classList.toggle('active', detected === 'edit');
    if (railClone) railClone.classList.toggle('active', detected === 'clone');
  }

  if ($('detectedIntentBadge')) {
    $('detectedIntentBadge').onclick = () => {
      const cur = detectGenerationIntent();
      const order = state.hasActiveVideo && state.activeRunId ? ['new', 'edit', 'clone'] : ['new', 'clone'];
      const next = order[(order.indexOf(cur) + 1) % order.length];
      state.modeOverride = next;
      updateDetectedIntentUI();
      checkConflictBadge();
    };
  }

  function clearTransientComposerAttachments(resetChars = true) {
    state.attachedMediaRefs.forEach(item => {
      if (item && item.thumbUrl && item.thumbUrl.startsWith('blob:')) {
        try { URL.revokeObjectURL(item.thumbUrl); } catch {}
      }
      if (item && item.videoObjUrl) {
        try { URL.revokeObjectURL(item.videoObjUrl); } catch {}
      }
    });
    state.attachedMediaRefs = [];
    renderRefMediaStrip();
    state.attachedAudioFile = null;
    if ($('attachAudioInput')) $('attachAudioInput').value = '';
    if ($('attachAudioBtn')) {
      $('attachAudioBtn').style.color = '';
      $('attachAudioBtn').title = 'Attach optional audio/voiceover';
    }
    if (resetChars) {
      state.selectedCharacters = [];
      state.charAutoMatch = true;
      renderSelectedCharacterChips();
    }
  }

  function setComposerMode(mode, focusTarget = true) {
    const eff = ['new', 'edit', 'clone', 'auto'].includes(mode) ? mode : 'auto';
    if (eff === 'new') {
      const curPrompt = ($('storyPromptInput')?.value || '').trim();
      if (curPrompt && curPrompt === state.lastGeneratedPrompt) {
        if ($('storyPromptInput')) $('storyPromptInput').value = '';
        autoResizePrompt();
      }
      state.lastGeneratedStory = '';
      state.lastGeneratedPrompt = '';
      state.lastCheckpointRunId = '';
      state.selectedClipUid = '';
      state.playheadSec = 0;
      clearTransientComposerAttachments(true);
    }
    state.modeOverride = eff === 'auto' ? null : eff;
    updateDetectedIntentUI();
    if (focusTarget) {
      togglePromptSidebar(true);
      if (eff === 'clone' && !state.attachedMediaRefs.length) {
        $('attachRefMediaInput')?.click();
      } else {
        $('storyPromptInput')?.focus();
      }
    }
  }

  if ($('railModeNewBtn')) {
    $('railModeNewBtn').onclick = () => setComposerMode('new', true);
  }
  if ($('railModeEditBtn')) {
    $('railModeEditBtn').onclick = () => {
      if (!state.hasActiveVideo || !state.activeRunId) {
        setStatusLog($('promptStatusLog'), 'Generate or select a video from History first before editing it.', 'warn');
        return;
      }
      setComposerMode('edit', true);
    };
  }
  if ($('railModeCloneBtn')) {
    $('railModeCloneBtn').onclick = () => setComposerMode('clone', true);
  }
  if ($('overrideNewModeBtn')) {
    $('overrideNewModeBtn').onclick = () => setComposerMode('new', true);
  }

  function checkConflictBadge() {}

  if ($('storyPromptInput')) {
    $('storyPromptInput').addEventListener('input', () => {
      if (state.modeOverride === 'edit' && $('storyPromptInput').value.trim().length >= 90 && $('storyPromptInput').value.trim() !== state.lastGeneratedPrompt) {
        state.modeOverride = null;
      }
      updateDetectedIntentUI();
    });
  }
  if ($('composerSettingsBtn') && $('composerSettingsDropdown')) {
    $('composerSettingsBtn').onclick = e => {
      e.stopPropagation();
      $('composerSettingsDropdown').classList.toggle('hidden');
    };
    document.addEventListener('click', e => {
      if ($('composerSettingsDropdown') && !e.target.closest('#composerSettingsWrap')) {
        $('composerSettingsDropdown').classList.add('hidden');
      }
    });
  }
  if ($('toggleRecentChatsBtn') && $('recentChatsPanel')) {
    $('toggleRecentChatsBtn').onclick = () => {
      const willOpen = $('recentChatsPanel').classList.contains('hidden');
      $('recentChatsPanel').classList.toggle('hidden', !willOpen);
      $('toggleRecentChatsBtn').classList.toggle('active', willOpen);
      if (willOpen) renderRecentChatsPanel();
    };
  }
  if ($('closeRecentChatsBtn') && $('recentChatsPanel')) {
    $('closeRecentChatsBtn').onclick = () => {
      $('recentChatsPanel').classList.add('hidden');
      $('toggleRecentChatsBtn')?.classList.remove('active');
    };
  }
  window.addEventListener('beforeunload', () => {
    if (state.chatUiMessages.length) saveCurrentChatSession(false);
  });
  if ($('newAiChatBtn')) {
    $('newAiChatBtn').onclick = () => {
      togglePromptSidebar(true);
      $('recentChatsPanel')?.classList.add('hidden');
      $('toggleRecentChatsBtn')?.classList.remove('active');
      resetAiDirectorFeed(true, true);
      $('storyPromptInput')?.focus();
    };
  }
  if ($('clearAiChatBtn')) {
    $('clearAiChatBtn').onclick = () => {
      $('composerSettingsDropdown')?.classList.add('hidden');
      resetAiDirectorFeed(true, true);
    };
  }
  if ($('askAiChatBtn')) {
    $('askAiChatBtn').onclick = () => sendAiChatMessage();
  }
  resetAiDirectorFeed();
  updateHistoryButtonsUI();

  // =========================================================================
  // 1. REAL GOOGLE OAUTH AUTH FLOW (NO FAKE LOGIN)
  // =========================================================================
  function saveSessionMeta(user, accessVerified) {
    try {
      if (user) {
        localStorage.setItem(SESSION_META_KEY, JSON.stringify({
          user,
          accessVerified: Boolean(accessVerified),
          savedAt: Date.now()
        }));
      }
    } catch {}
  }

  function loadSessionMeta() {
    try {
      const raw = localStorage.getItem(SESSION_META_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function clearSessionMeta() {
    try { localStorage.removeItem(SESSION_META_KEY); } catch {}
  }

  async function checkAuthSilentRefresh() {
    try {
      const res = await fetch('/api/auth/status', { cache: 'no-store' });
      if (!res.ok) return; // Transient 5xx/429: NEVER log the user out!
      const auth = await res.json();
      if (auth.authenticated && auth.user) {
        state.accessVerified = Boolean(auth.access_verified);
        state.isAdmin = Boolean(auth.is_admin);
        state.user = auth.user;
        saveSessionMeta(auth.user, state.accessVerified);
        if (auth.quota) renderQuotaPill(auth.quota);
        if (auth.needs_google_reauth) {
          setStatusLog($('promptStatusLog'), 'Your Google API permission needs a quick refresh — click Reconnect Google.', 'error');
        }
      } else if (auth.authenticated === false) {
        clearSessionMeta();
        hideAccessGate();
        showHomeAuthView();
      }
    } catch {
      // Transient network / cold start blip: keep signed in silently!
    }
  }

  async function checkAuthAndBoot(retryDepth = 0) {
    if (silentRetryTimer) { clearTimeout(silentRetryTimer); silentRetryTimer = null; }
    const params = new URLSearchParams(window.location.search);
    const authErr = params.get('auth_error');
    if (authErr) {
      $('homeAuthError').textContent = `Google Sign-In Error: ${authErr}`;
      $('homeAuthError').classList.remove('hidden');
      window.history.replaceState({}, '', '/');
    }

    try {
      const auth = await apiJson('/api/auth/status', { cache: 'no-store' });
      state.googleOAuthConfigured = Boolean(auth.google_oauth_configured);
      state.redirectUri = auth.redirect_uri || '';
      state.accessVerified = Boolean(auth.access_verified);
      state.isAdmin = Boolean(auth.is_admin);

      if (auth.authenticated && auth.user) {
        saveSessionMeta(auth.user, state.accessVerified);
        if (!state.accessVerified) {
          showAccessGate(auth.user);
        } else {
          hideAccessGate();
          renderQuotaPill(auth.quota);
          await enterStudioWorkspace(auth.user);
          if (auth.needs_google_reauth) {
            setStatusLog($('promptStatusLog'), 'Your Google API permission needs renewal — click Reconnect Google.', 'error');
          }
        }
      } else {
        clearSessionMeta();
        hideAccessGate();
        showHomeAuthView();
      }
    } catch (err) {
      // Transient server restart / 5xx / network error: preserve signed-in state & retry with backoff
      const cached = loadSessionMeta();
      if (state.user || (cached && cached.user)) {
        const u = state.user || cached.user;
        state.accessVerified = state.user ? state.accessVerified : Boolean(cached.accessVerified);
        if (state.accessVerified) {
          hideAccessGate();
          if ($('studioView')?.classList.contains('hidden')) {
            await enterStudioWorkspace(u).catch(() => {});
          }
          setStatusLog($('promptStatusLog'), 'Connection temporarily interrupted — keeping your session active and retrying...', 'warn', 5000);
        }
        const delay = retryDepth === 0 ? 2500 : 6000;
        if (retryDepth < 3) {
          silentRetryTimer = setTimeout(() => checkAuthAndBoot(retryDepth + 1), delay);
        }
        return;
      }
      $('homeAuthError').textContent = err.message;
      $('homeAuthError').classList.remove('hidden');
      hideAccessGate();
      showHomeAuthView();
    }
  }

  window.addEventListener('focus', () => {
    if (state.user) checkAuthSilentRefresh();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.user) {
      checkAuthSilentRefresh();
    }
  });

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

  function syncStyleTierUI() {
    const hasPremium = Boolean(
      state.isAdmin ||
      state.plan === 'premium' ||
      (Array.isArray(state.styleAccess) && state.styleAccess.includes('premium'))
    );
    if (!hasPremium && state.styleTier === 'premium') {
      state.styleTier = '2d_classic';
    }
    const cBtn = $('tierClassicBtn');
    const c3dBtn = $('tier3dClayBtn');
    const pBtn = $('tierPremiumBtn');
    const pBadge = $('tierProBadge');
    if (cBtn) cBtn.classList.toggle('active', state.styleTier === '2d_classic' || !state.styleTier);
    if (c3dBtn) c3dBtn.classList.toggle('active', state.styleTier === '3d_clay');
    if (pBtn) {
      pBtn.classList.toggle('active', state.styleTier === 'premium');
      pBtn.classList.toggle('locked', !hasPremium);
    }
    if (pBadge) pBadge.textContent = hasPremium ? 'PLUS' : 'PRO';
    if ($('characterPickerModal') && !$('characterPickerModal').classList.contains('hidden')) {
      renderCharacterModalGrids();
      if ($('charBuilderCard') && !$('charBuilderCard').classList.contains('hidden')) {
        updateBuilderPreview();
      }
    }
  }

  function renderQuotaPill(quota) {
    const pill = $('userQuotaPill');
    if (!quota) return;
    state.quota = quota;
    state.plan = String(quota.plan || (state.isAdmin ? 'premium' : 'free')).toLowerCase();
    state.styleAccess = Array.isArray(quota.style_access)
      ? quota.style_access
      : (state.plan === 'premium' ? ['2d_classic', 'classic_2d', 'premium'] : ['2d_classic', 'classic_2d']);
    syncStyleTierUI();
    if (!pill) return;
    const rem = Number(quota.remaining_today ?? 5);
    const lim = Number(quota.daily_limit ?? 5);
    const days = Number(quota.days_left ?? 30);
    const planLbl = state.plan === 'premium' ? 'Premium' : 'Free • 2D Classic';
    pill.textContent = `⬇ ${rem}/${lim} downloads left today (${planLbl})`;
    pill.title = `Plan: ${planLbl} • ${rem} of ${lim} video downloads left today • Access valid for ${days}d`;
    pill.classList.toggle('low', rem <= 1 || days <= 3);
    pill.classList.remove('hidden');

    if ($('userDropdownPlanBadge')) {
      $('userDropdownPlanBadge').textContent = `${state.plan === 'premium' ? '💎 Premium' : '🆓 Free'} • ${rem}/${lim} left`;
    }
    if ($('profileHubPlanPill')) {
      $('profileHubPlanPill').textContent = `${state.plan === 'premium' ? '💎 Premium Plan' : '🆓 Free Plan'} • ${rem}/${lim} downloads left (${days}d)`;
      $('profileHubPlanPill').classList.toggle('is-prem', state.plan === 'premium');
    }
  }

  // =========================================================================
  // 1B. POPUPS: DAILY LIMIT REACHED, ERROR DETAILS, FIRST-TIME PREMIUM & API KEY
  // =========================================================================
  function isDailyLimitErrorMessage(msg) {
    return /daily download limit reached|download limit reached|daily limit/i.test(String(msg || ''));
  }

  function showLimitReachedPopup(rawMessage = '') {
    const q = state.quota || {};
    const isPrem = state.plan === 'premium' || state.isAdmin;
    const lim = Number(q.daily_limit ?? (isPrem ? 10 : 5));
    const used = Number(q.daily_used ?? lim);
    if ($('limitReachedSummary')) {
      $('limitReachedSummary').textContent = rawMessage ||
        `You have used ${used}/${lim} video downloads allowed today (${isPrem ? 'Premium Plan' : 'Free Plan'}).`;
    }
    if ($('limitReachedDetail')) {
      $('limitReachedDetail').textContent = isPrem
        ? 'You can still generate and edit new videos anytime. Your daily download limit will automatically reset tomorrow.'
        : 'You can still generate and edit new videos, and download again tomorrow once your quota resets. Upgrade to Premium for 10 downloads per day!';
    }
    if ($('limitWhatsappBtn')) $('limitWhatsappBtn').classList.toggle('hidden', isPrem);
    if ($('limitEnterCodeBtn')) $('limitEnterCodeBtn').classList.toggle('hidden', isPrem);
    $('limitReachedModal')?.classList.remove('hidden');
  }

  function closeLimitReachedPopup() {
    $('limitReachedModal')?.classList.add('hidden');
  }
  if ($('closeLimitModalBtn')) $('closeLimitModalBtn').onclick = closeLimitReachedPopup;
  if ($('okLimitModalBtn')) $('okLimitModalBtn').onclick = closeLimitReachedPopup;
  if ($('limitEnterCodeBtn')) {
    $('limitEnterCodeBtn').onclick = () => {
      closeLimitReachedPopup();
      openUnlockPremiumModal();
    };
  }

  let errorRetryHandler = null;
  function explainErrorReason(rawMessage = '', opts = {}) {
    const msg = String(rawMessage || 'Unknown error occurred.');
    const low = msg.toLowerCase();
    const status = Number(opts.status || 0);
    const ctx = String(opts.context || '').toLowerCase();

    if (ctx === 'extract' || /youtube|instagram|reel|yt-dlp|transcrib|url download/i.test(low)) {
      if (/429|too many requests|rate[- ]?limit/i.test(low)) {
        return {
          title: '⚠ Why Did This Error Occur? — Instagram / Source Rate Limit',
          explain: 'Instagram or the video platform temporarily rate-limited automated requests from the server (HTTP 429). Wait a moment and retry, try another public Reel/Shorts link, or download the video and attach it directly using +.'
        };
      }
      return {
        title: '⚠ Why Did This Error Occur? — URL Extraction Failed',
        explain: 'Could not extract media from the provided YouTube or Instagram Reel URL. The link may be private, deleted, login-gated, or blocked by the platform. Try a different public Reel or Shorts link, or attach the video directly using +.'
      };
    }
    if (status === 429 || /429|quota|rate limit|resource_exhausted|too many requests|exhausted/i.test(low)) {
      return {
        title: '⚠ Why Did This Error Occur? — API / Rate Limit',
        explain: 'The selected AI model or API key has temporarily reached its request limit. If you are using your own API key, click "Check / Remove API Key" to remove it and switch back to Admin API, or select another model and retry.'
      };
    }
    if (status === 401 || status === 403 || /api[ _-]?key|unauthorized|forbidden|invalid.*key|permission|authentication|access locked|blocked|expired/i.test(low)) {
      if (/premium|2d classic|access locked|expired|unique id|blocked by the administrator/i.test(low)) {
        return {
          title: '⚠ Why Did This Error Occur? — Plan / Access Restriction',
          explain: 'This feature is outside your current plan or account access (for example, Premium Characters require a Premium plan, or your pass has expired/been locked). Switch to 2D Classic or contact Admin on WhatsApp.'
        };
      }
      return {
        title: '⚠ Why Did This Error Occur? — API Key / Authentication Issue',
        explain: 'The configured API key is invalid, expired, or lacks permission for the selected model. Open "Check / Remove API Key" to enter a valid key or remove your key to fall back to Admin API.'
      };
    }
    if (/network|failed to fetch|timeout|timed out|stream ended|econnreset|502|503|504/i.test(low)) {
      return {
        title: '⚠ Why Did This Error Occur? — Network / Server Timeout',
        explain: 'Your internet connection was interrupted or the AI server timed out before completing the response. Please click Retry below to try again.'
      };
    }
    if (/story|prompt|instruction|character|vision|attached media|1 min|duration/i.test(low)) {
      return {
        title: '⚠ Why Did This Error Occur? — Input / Media Requirement',
        explain: 'Required story or prompt instructions are missing, or cloning attached media requires a Gemini/Vision-capable model to be selected.'
      };
    }
    if (ctx === 'export' || /webcodecs|mediarecorder|encoding|mp4|export/i.test(low)) {
      return {
        title: '⚠ Why Did This Error Occur? — Video Export Issue',
        explain: 'An error occurred while encoding the MP4 video in your browser (this can happen due to low memory or switching tabs during export). Keep this tab open and try exporting in 1080p.'
      };
    }
    return {
      title: '⚠ Why Did This Error Occur? — Technical Error',
      explain: 'An unexpected issue occurred while processing your request. Review the technical detail below, click Retry, check your API key, or contact Admin on WhatsApp for help.'
    };
  }

  function showErrorReasonPopup(rawMessage = '', opts = {}) {
    const info = explainErrorReason(rawMessage, opts);
    if ($('errorReasonTitle')) $('errorReasonTitle').textContent = info.title;
    if ($('errorReasonExplain')) $('errorReasonExplain').textContent = info.explain;
    if ($('errorReasonTech')) $('errorReasonTech').textContent = String(rawMessage || 'Unknown error');

    const retryBtn = $('errorRetryStepBtn');
    if (retryBtn) {
      if (typeof opts.onRetry === 'function') {
        errorRetryHandler = opts.onRetry;
        retryBtn.classList.remove('hidden');
      } else {
        errorRetryHandler = null;
        retryBtn.classList.add('hidden');
      }
    }
    if ($('errorWhatsappSupportBtn')) {
      const txt = `Hello Admin, I got an error on Zuppo AI Studio: ${String(rawMessage || '').slice(0, 180)}`;
      $('errorWhatsappSupportBtn').href = `https://wa.me/918700822791?text=${encodeURIComponent(txt)}`;
    }
    $('errorReasonModal')?.classList.remove('hidden');
  }

  function closeErrorReasonPopup() {
    $('errorReasonModal')?.classList.add('hidden');
  }
  if ($('closeErrorReasonBtn')) $('closeErrorReasonBtn').onclick = closeErrorReasonPopup;
  if ($('okErrorReasonBtn')) $('okErrorReasonBtn').onclick = closeErrorReasonPopup;
  if ($('errorRetryStepBtn')) {
    $('errorRetryStepBtn').onclick = () => {
      const fn = errorRetryHandler;
      closeErrorReasonPopup();
      if (typeof fn === 'function') fn();
    };
  }
  if ($('errorOpenApiBtn')) {
    $('errorOpenApiBtn').onclick = () => {
      closeErrorReasonPopup();
      openQuickApiKeyModal();
    };
  }

  function syncQuickApiModalUI() {
    const pid = $('quickApiProviderSelect')?.value || 'gemini';
    const p = (state.providers || []).find(x => x.id === pid);
    const banner = $('quickApiSourceBanner');
    const rmBtn = $('quickRemoveApiKeyBtn');
    const isSavedUserKey = Boolean(p && p.connected && p.source === 'saved');
    if (banner) {
      banner.classList.toggle('is-user', isSavedUserKey);
      if (isSavedUserKey) {
        banner.textContent = `✓ Currently using your own ${p.name} API key (${p.key_hint || 'Saved'}). Removing it switches back to Admin API.`;
      } else if (p && p.connected) {
        banner.textContent = `⚡ Currently using Admin API Pool (${p.name}). You can optionally add your own API key below.`;
      } else {
        banner.textContent = `ℹ No API key is set for ${p ? p.name : pid} yet — add your key or use a model powered by Admin API.`;
      }
    }
    if (rmBtn) rmBtn.classList.toggle('hidden', !isSavedUserKey);
    if ($('quickApiKeyInput')) {
      $('quickApiKeyInput').value = '';
      $('quickApiKeyInput').placeholder = p?.key_placeholder || 'Paste your API key...';
    }
    if ($('quickApiStatusLog')) {
      $('quickApiStatusLog').textContent = '';
      $('quickApiStatusLog').classList.add('hidden');
    }
  }

  function openQuickApiKeyModal() {
    if ($('quickApiProviderSelect')) {
      if (!['gemini', 'groq', 'openrouter'].includes($('quickApiProviderSelect').value)) {
        $('quickApiProviderSelect').value = 'gemini';
      }
    }
    syncQuickApiModalUI();
    $('firstTimeApiKeyModal')?.classList.remove('hidden');
  }

  function closeQuickApiKeyModal() {
    $('firstTimeApiKeyModal')?.classList.add('hidden');
  }

  if ($('quickApiProviderSelect')) $('quickApiProviderSelect').onchange = syncQuickApiModalUI;
  if ($('closeFirstTimeApiBtn')) $('closeFirstTimeApiBtn').onclick = closeQuickApiKeyModal;
  if ($('quickSkipApiKeyBtn')) $('quickSkipApiKeyBtn').onclick = closeQuickApiKeyModal;

  if ($('quickSaveApiKeyBtn')) {
    $('quickSaveApiKeyBtn').onclick = async () => {
      const pid = $('quickApiProviderSelect')?.value || 'gemini';
      const api_key = ($('quickApiKeyInput')?.value || '').trim();
      const stEl = $('quickApiStatusLog');
      if (!api_key) {
        setStatusLog(stEl, 'Please paste your API key first, or click "Use Admin API →".', 'error');
        return;
      }
      $('quickSaveApiKeyBtn').disabled = true;
      setStatusLog(stEl, `Verifying your ${pid.toUpperCase()} API key...`);
      try {
        const res = await apiJson('/api/models/connect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: pid, api_key })
        });
        await loadModelCatalog();
        syncQuickApiModalUI();
        setStatusLog(stEl, `✓ ${res.message || 'Your API key is saved and active!'}`, 'ok');
        setTimeout(() => closeQuickApiKeyModal(), 1100);
      } catch (err) {
        setStatusLog(stEl, `Error: ${err.message}`, 'error');
      } finally {
        $('quickSaveApiKeyBtn').disabled = false;
      }
    };
  }

  if ($('quickRemoveApiKeyBtn')) {
    $('quickRemoveApiKeyBtn').onclick = async () => {
      const pid = $('quickApiProviderSelect')?.value || 'gemini';
      if (!confirm(`Remove your saved ${pid.toUpperCase()} API key? Admin's API key will be used automatically instead.`)) return;
      $('quickRemoveApiKeyBtn').disabled = true;
      try {
        await apiJson('/api/models/disconnect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: pid })
        });
        await loadModelCatalog();
        syncQuickApiModalUI();
        setStatusLog($('quickApiStatusLog'), '✓ Your API key was removed — Admin API is now active!', 'ok');
      } catch (err) {
        setStatusLog($('quickApiStatusLog'), `Error: ${err.message}`, 'error');
      } finally {
        $('quickRemoveApiKeyBtn').disabled = false;
      }
    };
  }

  function markOnboardingDoneForUser() {
    const email = (state.user?.email || 'default').trim().toLowerCase();
    try { localStorage.setItem(`zuppo_onboard_done_v1_${email}`, '1'); } catch {}
  }

  function finishPremiumStepAndOpenApi() {
    $('firstTimePremiumModal')?.classList.add('hidden');
    markOnboardingDoneForUser();
    openQuickApiKeyModal();
  }

  if ($('firstTimeSkipPremBtn')) $('firstTimeSkipPremBtn').onclick = finishPremiumStepAndOpenApi;
  if ($('closeFirstTimePremBtn')) $('closeFirstTimePremBtn').onclick = finishPremiumStepAndOpenApi;
  if ($('firstTimeHaveCodeBtn')) {
    $('firstTimeHaveCodeBtn').onclick = () => {
      $('firstTimePremiumModal')?.classList.add('hidden');
      markOnboardingDoneForUser();
      openUnlockPremiumModal();
    };
  }

  function maybeRunFirstTimeOnboarding(user) {
    if (state.onboardingShownThisSession) return;
    const email = (user?.email || 'default').trim().toLowerCase();
    let alreadyDone = false;
    try { alreadyDone = localStorage.getItem(`zuppo_onboard_done_v1_${email}`) === '1'; } catch {}
    if (alreadyDone) return;
    state.onboardingShownThisSession = true;
    const isPrem = state.plan === 'premium' || state.isAdmin;
    if (!isPrem && $('firstTimePremiumModal')) {
      $('firstTimePremiumModal').classList.remove('hidden');
    } else {
      markOnboardingDoneForUser();
      openQuickApiKeyModal();
    }
  }

  // =========================================================================
  // 1C. PROFILE HUB (HOW TO USE TOOL + ADMIN & USER QUICK SITES)
  // =========================================================================
  function isSafeExternalUrl(rawUrl) {
    try {
      const u = new URL(String(rawUrl || '').trim());
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }

  function renderAdminRailLinks() {
    const wrap = $('adminRailLinks');
    const sep = $('adminRailLinksSep');
    if (!wrap || !sep) return;
    wrap.innerHTML = '';
    const links = (state.adminLinks || []).filter(item => isSafeExternalUrl(item?.url));
    if (!links.length) {
      sep.classList.add('hidden');
      wrap.classList.add('hidden');
      return;
    }
    sep.classList.remove('hidden');
    wrap.classList.remove('hidden');
    links.forEach(item => {
      const a = document.createElement('a');
      a.className = 'rail-admin-link-btn';
      a.href = item.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.title = `${item.title} — ${item.url}`;

      const ico = document.createElement('span');
      ico.className = 'rail-ico';
      ico.textContent = item.icon || '🌐';

      const lbl = document.createElement('span');
      lbl.className = 'rail-lbl';
      lbl.textContent = item.title || 'Site';

      a.append(ico, lbl);
      wrap.appendChild(a);
    });
  }

  function buildProfileSiteRow(item, isUserOwned) {
    const row = document.createElement('div');
    row.className = 'site-link-row';

    const meta = document.createElement('div');
    meta.className = 'site-link-meta';

    const ico = document.createElement('div');
    ico.className = 'site-link-ico';
    ico.textContent = item.icon || (isUserOwned ? '🔗' : '🌐');

    const txt = document.createElement('div');
    txt.className = 'site-link-txt';
    const titleEl = document.createElement('div');
    titleEl.className = 'site-link-title';
    titleEl.textContent = item.title || 'Website';
    const urlEl = document.createElement('div');
    urlEl.className = 'site-link-url';
    urlEl.textContent = item.url || '';
    txt.append(titleEl, urlEl);
    meta.append(ico, txt);

    const acts = document.createElement('div');
    acts.className = 'site-link-acts';
    if (isSafeExternalUrl(item.url)) {
      const visitA = document.createElement('a');
      visitA.className = 'btn accent sm';
      visitA.href = item.url;
      visitA.target = '_blank';
      visitA.rel = 'noopener noreferrer';
      visitA.textContent = 'Visit ↗';
      acts.appendChild(visitA);
    }
    if (isUserOwned) {
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn danger sm';
      delBtn.textContent = '🗑';
      delBtn.title = 'Delete this personal site';
      delBtn.onclick = async () => {
        try {
          const res = await apiJson(`/api/links/user/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
          state.userLinks = res.user_links || [];
          saveUserLinksVault(state.userLinks);
          renderProfileLinks();
        } catch (err) {
          setStatusLog($('userLinksStatusLog'), err.message || 'Delete failed.', 'error', 4000);
        }
      };
      acts.appendChild(delBtn);
    }
    row.append(meta, acts);
    return row;
  }

  function renderProfileLinks() {
    const admBox = $('profileAdminLinksList');
    const usrBox = $('profileUserLinksList');
    if (admBox) {
      admBox.innerHTML = '';
      if (!state.adminLinks.length) {
        const emp = document.createElement('div');
        emp.style.cssText = 'font-size:12px;color:#94a3b8;padding:4px 2px;';
        emp.textContent = 'No global Admin sites have been added yet.';
        admBox.appendChild(emp);
      } else {
        state.adminLinks.forEach(item => admBox.appendChild(buildProfileSiteRow(item, false)));
      }
    }
    if (usrBox) {
      usrBox.innerHTML = '';
      if (!state.userLinks.length) {
        const emp = document.createElement('div');
        emp.style.cssText = 'font-size:12px;color:#94a3b8;padding:4px 2px;';
        emp.textContent = 'You have not added any personal sites yet. Add any website URL above for quick access!';
        usrBox.appendChild(emp);
      } else {
        state.userLinks.forEach(item => usrBox.appendChild(buildProfileSiteRow(item, true)));
      }
    }
  }

  function userLinksVaultKey() {
    const email = (state.user?.email || 'default').trim().toLowerCase();
    return `zuppo_user_links_v1_${email}`;
  }

  function saveUserLinksVault(links) {
    try {
      localStorage.setItem(userLinksVaultKey(), JSON.stringify(Array.isArray(links) ? links : []));
    } catch {}
  }

  function readUserLinksVault() {
    try {
      const raw = localStorage.getItem(userLinksVaultKey());
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async function loadQuickLinks() {
    try {
      const res = await apiJson('/api/links');
      state.adminLinks = Array.isArray(res.admin_links) ? res.admin_links : [];
      let srvUserLinks = Array.isArray(res.user_links) ? res.user_links : [];
      const localUserLinks = readUserLinksVault();
      if (srvUserLinks.length === 0 && localUserLinks.length > 0) {
        const restored = [];
        for (const item of localUserLinks) {
          if (!item || !item.title || !item.url) continue;
          try {
            const addRes = await apiJson('/api/links/user', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ title: item.title, url: item.url, icon: item.icon || '🔗' })
            });
            if (Array.isArray(addRes.user_links)) srvUserLinks = addRes.user_links;
          } catch {}
        }
      }
      state.userLinks = srvUserLinks;
      saveUserLinksVault(state.userLinks);
      renderAdminRailLinks();
      renderProfileLinks();
    } catch {}
  }

  function switchProfileHubTab(tabName) {
    document.querySelectorAll('#profileHubTabs .char-tab-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.ptab === tabName);
    });
    if ($('profilePaneGuide')) $('profilePaneGuide').classList.toggle('hidden', tabName !== 'guide');
    if ($('profilePaneLinks')) $('profilePaneLinks').classList.toggle('hidden', tabName !== 'links');
  }

  function openProfileHub(tabName = 'guide') {
    if ($('profileHubName')) $('profileHubName').textContent = state.user?.name || 'Google User';
    if ($('profileHubEmail')) $('profileHubEmail').textContent = state.user?.email || '';
    switchProfileHubTab(tabName);
    renderProfileLinks();
    $('profileHubModal')?.classList.remove('hidden');
  }

  document.querySelectorAll('#profileHubTabs .char-tab-btn').forEach(btn => {
    btn.onclick = () => switchProfileHubTab(btn.dataset.ptab || 'guide');
  });
  if ($('closeProfileHubBtn')) $('closeProfileHubBtn').onclick = () => $('profileHubModal')?.classList.add('hidden');
  if ($('profileOpenApiBtn')) {
    $('profileOpenApiBtn').onclick = () => {
      $('profileHubModal')?.classList.add('hidden');
      openQuickApiKeyModal();
    };
  }
  if ($('profileOpenSocialsBtn')) {
    $('profileOpenSocialsBtn').onclick = () => {
      $('profileHubModal')?.classList.add('hidden');
      $('socialShowcaseModal')?.classList.remove('hidden');
    };
  }
  if ($('openSocialShowcaseBtn')) {
    $('openSocialShowcaseBtn').onclick = () => {
      loadPublicSocialShowcase();
      $('socialShowcaseModal')?.classList.remove('hidden');
    };
  }
  if ($('closeSocialShowcaseBtn')) {
    $('closeSocialShowcaseBtn').onclick = () => $('socialShowcaseModal')?.classList.add('hidden');
  }
  if ($('socialShowcaseModal')) {
    $('socialShowcaseModal').addEventListener('click', e => {
      if (e.target === $('socialShowcaseModal')) $('socialShowcaseModal').classList.add('hidden');
    });
  }

  // =========================================================================
  // 1D. CREATOR SOCIAL MEDIA SHOWCASE (TOP YOUTUBE/IG SWITCHER + 3-VIDEO LOOP)
  // =========================================================================
  let showcaseState = {
    platform: 'youtube',
    offset: 0,
    links: [],
    videos: []
  };

  function getSocialBrandSvg(platform) {
    const p = String(platform || '').toLowerCase();
    if (p === 'youtube') {
      return '<svg viewBox="0 0 28 20" width="28" height="20" aria-hidden="true"><rect width="28" height="20" rx="5" fill="#FF0000"/><polygon points="11.2,5.5 19.6,10 11.2,14.5" fill="#FFFFFF"/></svg>';
    }
    if (p === 'instagram') {
      return '<svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true"><defs><linearGradient id="igBrandGrad" x1="0%" y1="100%" x2="100%" y2="0%"><stop offset="0%" stop-color="#feda75"/><stop offset="25%" stop-color="#fa7e1e"/><stop offset="50%" stop-color="#d62976"/><stop offset="75%" stop-color="#962fbf"/><stop offset="100%" stop-color="#4f5bd5"/></linearGradient></defs><rect width="24" height="24" rx="6" fill="url(#igBrandGrad)"/><rect x="4.5" y="4.5" width="15" height="15" rx="4.2" fill="none" stroke="#FFFFFF" stroke-width="1.8"/><circle cx="12" cy="12" r="3.4" fill="none" stroke="#FFFFFF" stroke-width="1.8"/><circle cx="16.6" cy="7.4" r="1.1" fill="#FFFFFF"/></svg>';
    }
    if (p === 'telegram') {
      return '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#26A5E4"/><path d="M17.2 7.4L6.3 11.6c-.7.3-.7.7-.1.9l2.8.9 6.5-4.1c.3-.2.6-.1.4.1l-5.3 4.8-.2 2.9c.3 0 .5-.1.7-.3l1.4-1.3 2.8 2.1c.5.3.9.1 1-.5l1.9-8.9c.2-.7-.3-1-.9-.8z" fill="#fff"/></svg>';
    }
    return '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="#0284c7"/><path d="M12 2a14 14 0 0 0 0 20M12 2a14 14 0 0 1 0 20M2 12h20" stroke="#fff" stroke-width="1.5" fill="none"/></svg>';
  }

  function extractYouTubeId(rawUrl) {
    try {
      const u = new URL(String(rawUrl || '').trim());
      const host = u.hostname.replace(/^www\./, '').toLowerCase();
      if (host === 'youtu.be') return u.pathname.split('/').filter(Boolean)[0] || '';
      if (host.includes('youtube.com')) {
        if (u.searchParams.get('v')) return u.searchParams.get('v');
        const parts = u.pathname.split('/').filter(Boolean);
        if ((parts[0] === 'shorts' || parts[0] === 'embed' || parts[0] === 'live') && parts[1]) return parts[1];
      }
    } catch {}
    return '';
  }

  function extractInstagramShortcode(rawUrl) {
    try {
      const u = new URL(String(rawUrl || '').trim());
      if (!u.hostname.toLowerCase().includes('instagram.com')) return '';
      const m = u.pathname.match(/\/(?:reel|reels|p|tv)\/([A-Za-z0-9_-]+)/i);
      return m ? m[1] : '';
    } catch {}
    return '';
  }

  function isSafeMediaUrl(rawUrl) {
    const s = String(rawUrl || '').trim();
    if (!s) return false;
    if (s.startsWith('/api/public/social-thumb/') || s.startsWith('/static/showcase/')) return true;
    if (s.startsWith('data:image/svg+xml,')) return true;
    return isSafeExternalUrl(s);
  }

  let socialThumbRetryTimer = null;
  function renderShowcaseVideosInto(grid, prevBtn, nextBtn) {
    if (!grid) return false;
    grid.innerHTML = '';

    const plat = showcaseState.platform || 'youtube';
    const allValid = showcaseState.videos.filter(v => isSafeExternalUrl(v?.instagram_url));
    const pool = allValid.filter(v => String(v.platform || 'instagram').toLowerCase() === plat);

    if (prevBtn) prevBtn.disabled = pool.length <= 3;
    if (nextBtn) nextBtn.disabled = pool.length <= 3;

    if (!pool.length) {
      const ch = showcaseState.links.find(l => String(l.platform || '').toLowerCase() === plat);
      const chUrl = (ch && isSafeExternalUrl(ch.url))
        ? ch.url
        : (plat === 'youtube' ? 'https://www.youtube.com/@zuppo.ai4' : 'https://www.instagram.com/zuppo.ai4/');
      const emp = document.createElement('div');
      emp.className = 'showcase-empty-channel';
      const msg = document.createElement('div');
      msg.textContent = `Loading or no videos synced for ${plat === 'youtube' ? 'YouTube' : 'Instagram'} yet.`;
      const btn = document.createElement('a');
      btn.className = 'btn accent sm';
      btn.href = chUrl;
      btn.target = '_blank';
      btn.rel = 'noopener noreferrer';
      btn.textContent = plat === 'youtube' ? 'Watch on YouTube ↗' : 'Watch Reels on Instagram ↗';
      emp.append(msg, btn);
      grid.appendChild(emp);
      return false;
    }

    let missingThumbCount = 0;
    const showCount = Math.min(3, pool.length);
    const startIdx = ((showcaseState.offset % pool.length) + pool.length) % pool.length;
    for (let i = 0; i < showCount; i++) {
      const itemIdx = (startIdx + i) % pool.length;
      const vid = pool[itemIdx];
      const vPlat = String(vid.platform || plat).toLowerCase();
      const targetUrl = vid.instagram_url;
      const ytId = vPlat === 'youtube' ? extractYouTubeId(targetUrl) : '';
      const resolvedThumb = (vid.thumb_url && isSafeMediaUrl(vid.thumb_url))
        ? vid.thumb_url
        : (ytId ? `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg` : '');

      const card = document.createElement('a');
      card.className = 'showcase-vid-card';
      card.href = targetUrl;
      card.target = '_blank';
      card.rel = 'noopener noreferrer';
      card.title = `Watch "${vid.title}" on ${vPlat === 'youtube' ? 'YouTube' : 'Instagram'}`;

      const mediaWrap = document.createElement('div');
      mediaWrap.className = 'showcase-vid-media-wrap';
      if (vid.preview_video_url && isSafeMediaUrl(vid.preview_video_url)) {
        const videoEl = document.createElement('video');
        videoEl.className = 'showcase-vid-media';
        videoEl.src = vid.preview_video_url;
        videoEl.autoplay = true;
        videoEl.loop = true;
        videoEl.muted = true;
        videoEl.playsInline = true;
        mediaWrap.appendChild(videoEl);
      } else if (resolvedThumb) {
        const img = document.createElement('img');
        img.className = 'showcase-vid-media';
        img.src = resolvedThumb;
        img.alt = vid.title || 'Channel video thumbnail';
        img.referrerPolicy = 'no-referrer';
        img.loading = 'eager';
        mediaWrap.appendChild(img);
      } else {
        missingThumbCount++;
        const cleanPlaceholder = document.createElement('div');
        cleanPlaceholder.className = `showcase-vid-clean-bg ${vPlat === 'youtube' ? 'is-yt' : 'is-ig'}`;
        mediaWrap.appendChild(cleanPlaceholder);
      }
      card.appendChild(mediaWrap);

      const playBadge = document.createElement('div');
      playBadge.className = `showcase-vid-play-btn ${vPlat === 'youtube' ? 'is-yt' : 'is-ig'}`;
      playBadge.textContent = '▶';
      card.appendChild(playBadge);

      const bottomBar = document.createElement('div');
      bottomBar.className = 'showcase-vid-bottom-bar';
      const titleEl = document.createElement('div');
      titleEl.className = 'showcase-vid-title';
      titleEl.textContent = vid.title || 'Channel Video';
      const metaEl = document.createElement('div');
      metaEl.className = 'showcase-vid-dur';
      metaEl.textContent = `${vid.duration || (vPlat === 'youtube' ? 'YouTube' : 'Reel')} • ${vPlat === 'youtube' ? 'Watch on YouTube' : 'Watch on Instagram'}`;
      bottomBar.append(titleEl, metaEl);
      card.appendChild(bottomBar);

      grid.appendChild(card);
    }
    return missingThumbCount > 0;
  }

  function makeDemoThumbSvg(bg1, bg2, sceneKind, titleTxt, badgeTxt) {
    let sceneSvg = '';
    if (sceneKind === 'village') {
      sceneSvg = `
        <path d="M0 245 Q180 210 360 242 T640 232 L640 360 L0 360 Z" fill="#15803d" opacity="0.72"/>
        <path d="M0 278 Q220 250 420 282 T640 268 L640 360 L0 360 Z" fill="#065f46"/>
        <path d="M235 280 Q320 315 265 360 L375 360 Q410 315 330 275 Z" fill="#38bdf8" opacity="0.82"/>
        <g transform="translate(65,148)">
          <rect x="0" y="34" width="96" height="66" rx="6" fill="#fef3c7"/>
          <polygon points="-10,38 48,-6 106,38" fill="#ea580c"/>
          <rect x="34" y="62" width="24" height="38" rx="3" fill="#78350f"/>
        </g>
        <g transform="translate(198,136)">
          <circle cx="48" cy="48" r="24" fill="#f3c49a"/>
          <path d="M25 46 Q48 14 72 46" fill="#1e1b18"/>
          <circle cx="40" cy="48" r="3" fill="#111"/>
          <circle cx="56" cy="48" r="3" fill="#111"/>
          <path d="M41 58 Q48 64 55 58" stroke="#9a3412" stroke-width="2.5" fill="none" stroke-linecap="round"/>
          <rect x="26" y="72" width="44" height="62" rx="14" fill="#ef4444"/>
          <line x1="66" y1="86" x2="104" y2="54" stroke="#92400e" stroke-width="6" stroke-linecap="round"/>
          <polygon points="98,44 120,40 112,62" fill="#facc15"/>
        </g>
        <g transform="translate(390,154)">
          <ellipse cx="48" cy="70" rx="30" ry="38" fill="#f97316"/>
          <circle cx="48" cy="36" r="22" fill="#fb923c"/>
          <polygon points="28,22 36,4 44,20" fill="#ea580c"/>
          <polygon points="52,20 60,4 68,22" fill="#ea580c"/>
          <circle cx="41" cy="34" r="3" fill="#111"/>
          <circle cx="55" cy="34" r="3" fill="#111"/>
        </g>`;
    } else if (sceneKind === 'castle') {
      sceneSvg = `
        <circle cx="110" cy="74" r="2" fill="#fff"/><circle cx="185" cy="52" r="2.5" fill="#fde68a"/>
        <circle cx="490" cy="68" r="2" fill="#fff"/><circle cx="560" cy="110" r="2" fill="#fde68a"/>
        <path d="M0 282 Q240 245 640 278 L640 360 L0 360 Z" fill="#3b0764" opacity="0.8"/>
        <g transform="translate(390,96)">
          <rect x="18" y="60" width="130" height="120" fill="#4c1d95" rx="4"/>
          <polygon points="10,62 42,10 74,62" fill="#db2777"/>
          <polygon points="92,62 124,10 156,62" fill="#db2777"/>
          <rect x="64" y="114" width="38" height="66" rx="18" fill="#1e1b4b"/>
          <circle cx="83" cy="86" r="10" fill="#fde047"/>
        </g>
        <g transform="translate(175,134)">
          <circle cx="48" cy="48" r="23" fill="#f7cfb0"/>
          <path d="M24 54 Q48 12 72 54" fill="#92400e"/>
          <polygon points="34,26 40,12 48,22 56,12 62,26" fill="#facc15"/>
          <circle cx="40" cy="48" r="3" fill="#111"/><circle cx="56" cy="48" r="3" fill="#111"/>
          <polygon points="22,140 74,140 62,74 34,74" fill="#ec4899"/>
        </g>`;
    } else if (sceneKind === 'panda') {
      sceneSvg = `
        <rect x="74" y="20" width="16" height="340" rx="6" fill="#16a34a"/>
        <rect x="128" y="0" width="14" height="360" rx="6" fill="#15803d"/>
        <rect x="515" y="10" width="18" height="350" rx="6" fill="#16a34a"/>
        <path d="M0 284 Q300 245 640 282 L640 360 L0 360 Z" fill="#14532d"/>
        <g transform="translate(230,118)">
          <ellipse cx="90" cy="126" rx="54" ry="58" fill="#ffffff"/>
          <ellipse cx="52" cy="134" rx="16" ry="30" fill="#18181b"/>
          <ellipse cx="128" cy="134" rx="16" ry="30" fill="#18181b"/>
          <circle cx="90" cy="64" r="46" fill="#ffffff"/>
          <circle cx="56" cy="28" r="16" fill="#18181b"/>
          <circle cx="124" cy="28" r="16" fill="#18181b"/>
          <ellipse cx="73" cy="62" rx="12" ry="15" fill="#18181b"/>
          <ellipse cx="107" cy="62" rx="12" ry="15" fill="#18181b"/>
          <circle cx="74" cy="60" r="4" fill="#ffffff"/><circle cx="106" cy="60" r="4" fill="#ffffff"/>
          <ellipse cx="90" cy="78" rx="8" ry="5" fill="#18181b"/>
        </g>`;
    } else if (sceneKind === 'tea') {
      sceneSvg = `
        <path d="M0 285 L640 285 L640 360 L0 360 Z" fill="#27272a"/>
        <g transform="translate(150,92)">
          <rect x="16" y="42" width="280" height="150" rx="8" fill="#451a03"/>
          <polygon points="0,46 312,46 296,8 16,8" fill="#f59e0b"/>
          <rect x="44" y="88" width="224" height="22" rx="4" fill="#fef3c7"/>
          <text x="156" y="104" text-anchor="middle" fill="#b45309" font-family="Inter,sans-serif" font-size="14" font-weight="800">ZUPPO CHAI STALL</text>
          <circle cx="105" cy="145" r="20" fill="#f3c49a"/>
          <circle cx="205" cy="145" r="20" fill="#eab890"/>
        </g>`;
    } else if (sceneKind === 'space') {
      sceneSvg = `
        <circle cx="95" cy="80" r="2.5" fill="#fff"/><circle cx="220" cy="48" r="2" fill="#fde68a"/>
        <circle cx="510" cy="70" r="34" fill="#8b5cf6" opacity="0.85"/>
        <ellipse cx="510" cy="70" rx="64" ry="14" fill="none" stroke="#c4b5fd" stroke-width="4" transform="rotate(-18 510 70)"/>
        <g transform="translate(260,82) rotate(14)">
          <path d="M40 0 C65 36 65 96 40 130 C15 96 15 36 40 0 Z" fill="#f8fafc"/>
          <path d="M40 0 C54 20 58 34 40 36 C22 34 26 20 40 0 Z" fill="#ef4444"/>
          <circle cx="40" cy="64" r="14" fill="#38bdf8" stroke="#1e293b" stroke-width="4"/>
          <polygon points="18,96 2,126 24,118" fill="#f97316"/>
          <polygon points="62,96 78,126 56,118" fill="#f97316"/>
          <polygon points="28,130 40,168 52,130" fill="#facc15"/>
        </g>`;
    } else {
      sceneSvg = `
        <path d="M0 245 Q180 215 360 250 T640 240 L640 360 L0 360 Z" fill="#0369a1" opacity="0.8"/>
        <circle cx="500" cy="88" r="42" fill="#fde047" opacity="0.85"/>
        <g transform="translate(215,134)">
          <circle cx="48" cy="48" r="24" fill="#f5c79e"/>
          <path d="M24 44 Q48 14 72 44" fill="#1e293b"/>
          <rect x="26" y="74" width="44" height="58" rx="12" fill="#3b82f6"/>
        </g>`;
    }

    const escXml = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${bg1}"/>
          <stop offset="100%" stop-color="${bg2}"/>
        </linearGradient>
      </defs>
      <rect width="640" height="360" fill="url(#g)"/>
      ${sceneSvg}
      <rect x="18" y="18" width="142" height="28" rx="14" fill="rgba(17,18,22,0.72)"/>
      <text x="89" y="37" text-anchor="middle" fill="#fde68a" font-family="Inter,Segoe UI,sans-serif" font-size="13" font-weight="800">${escXml(badgeTxt)}</text>
      <rect x="0" y="294" width="640" height="66" fill="rgba(12,13,16,0.58)"/>
      <text x="320" y="330" text-anchor="middle" fill="#ffffff" font-family="Inter,Segoe UI,sans-serif" font-size="19" font-weight="700">${escXml(titleTxt)}</text>
    </svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
  }

  function makeSvgCardFallback(vid, isTall) {
    const sc = vid.sceneKind || (String(vid.platform || '').toLowerCase() === 'instagram' ? 'panda' : 'village');
    return makeDemoThumbSvg(
      vid.bg1 || (String(vid.platform || '').toLowerCase() === 'instagram' ? '#701a75' : '#1e3a8a'),
      vid.bg2 || '#111216',
      sc,
      (vid.title || 'Zuppo AI Story').slice(0, isTall ? 24 : 34),
      (vid.category || 'AI Story').slice(0, 15)
    );
  }

  const BUILTIN_HOME_VIDEO_TYPES = [
    { id: 'zup_01', ratioClass: 'ratio-wide', sceneKind: 'village', category: '2D Animation', title: 'AI 2D Animation Video', platform: 'youtube', thumb_url: '/static/showcase/story_01.jpg', instagram_url: 'https://www.youtube.com/@zuppo.ai4', subtitleLine: '2D cartoon & stick-figure story maker.' },
    { id: 'zup_02', ratioClass: 'ratio-wide', sceneKind: 'castle', category: 'Campfire Tale', title: 'Night Campfire Friends', platform: 'youtube', thumb_url: '/static/showcase/story_02.jpg', instagram_url: 'https://www.youtube.com/@zuppo.ai4', subtitleLine: 'Moonlit campfire animated story reel.' },
    { id: 'zup_03', ratioClass: 'ratio-tall', sceneKind: 'tea', category: 'Retail Comedy', title: 'Supermarket Stick Story', platform: 'instagram', thumb_url: '/static/showcase/story_03.jpg', instagram_url: 'https://www.instagram.com/zuppo.ai4/', subtitleLine: 'Relatable store counter comedy short.' },
    { id: 'zup_04', ratioClass: 'ratio-square', sceneKind: 'village', category: '3D Kids', title: 'Backyard Friends Tale', platform: 'instagram', thumb_url: '/static/showcase/story_04.jpg', instagram_url: 'https://www.instagram.com/zuppo.ai4/', subtitleLine: 'Vibrant 3D animated kids conversation.' },
    { id: 'zup_05', ratioClass: 'ratio-tall', sceneKind: 'space', category: 'Creator Growth', title: '10K to 2 Lakh Journey', platform: 'instagram', thumb_url: '/static/showcase/story_05.jpg', instagram_url: 'https://www.instagram.com/zuppo.ai4/', subtitleLine: 'Stick-character Hindi explainer short.' },
    { id: 'zup_06', ratioClass: 'ratio-wide', sceneKind: 'panda', category: 'AI Cartoons', title: 'Campfire Dog Adventure', platform: 'youtube', thumb_url: '/static/showcase/story_06.jpg', instagram_url: 'https://www.youtube.com/@zuppo.ai4', subtitleLine: 'Expressive cartoon adventure episode.' },
    { id: 'zup_07', ratioClass: 'ratio-wide', sceneKind: 'tea', category: 'Moral Story', title: 'Greedy Son Family Tale', platform: 'youtube', thumb_url: '/static/showcase/story_07.jpg', instagram_url: 'https://www.youtube.com/@zuppo.ai4', subtitleLine: 'Hindi village moral story video.' },
    { id: 'zup_08', ratioClass: 'ratio-wide', sceneKind: 'panda', category: 'Kids World', title: 'Little Story World', platform: 'youtube', thumb_url: '/static/showcase/story_08.jpg', instagram_url: 'https://www.youtube.com/@zuppo.ai4', subtitleLine: 'Colorful 3D kids & animal stories.' },
    { id: 'zup_09', ratioClass: 'ratio-wide', sceneKind: 'tea', category: 'Podcast Clip', title: 'Animated Podcast Show', platform: 'youtube', thumb_url: '/static/showcase/story_09.jpg', instagram_url: 'https://www.youtube.com/@zuppo.ai4', subtitleLine: 'Cartoon studio podcast dialogue clip.' },
    { id: 'zup_10', ratioClass: 'ratio-wide', sceneKind: 'castle', category: 'Bedtime Story', title: 'Family Storybook Magic', platform: 'youtube', thumb_url: '/static/showcase/story_10.jpg', instagram_url: 'https://www.youtube.com/@zuppo.ai4', subtitleLine: 'Pixar-style glowing storybook scene.' },
    { id: 'zup_11', ratioClass: 'ratio-square', sceneKind: 'village', category: 'Forest Tale', title: 'Woodland Book Adventure', platform: 'instagram', thumb_url: '/static/showcase/story_11.jpg', instagram_url: 'https://www.instagram.com/zuppo.ai4/', subtitleLine: 'Enchanted forest story with cute animals.' }
  ];

  let homeShowcaseIdx = 0;
  let homePlayerPlaying = false;
  let homeCanvasRaf = null;
  let homeDemoStartTs = 0;

  function stopHomeDemoAnimation() {
    homePlayerPlaying = false;
    if (homeCanvasRaf) {
      cancelAnimationFrame(homeCanvasRaf);
      homeCanvasRaf = null;
    }
    if ($('homePlayerPlayBtn')) $('homePlayerPlayBtn').classList.remove('is-playing');
    if ($('homePlayerBarPlayBtn')) $('homePlayerBarPlayBtn').textContent = '▶';
  }

  function getHomeShowcasePool() {
    const liveWithMedia = (showcaseState.videos || [])
      .filter(v => {
        if (!isSafeExternalUrl(v?.instagram_url)) return false;
        const yt = String(v.platform || '').toLowerCase() === 'youtube' ? extractYouTubeId(v.instagram_url) : '';
        return Boolean((v.thumb_url && isSafeMediaUrl(v.thumb_url)) || (v.preview_video_url && isSafeMediaUrl(v.preview_video_url)) || yt);
      })
      .map(v => ({
        ...v,
        category: v.category || (String(v.platform || '').toLowerCase() === 'instagram' ? 'Instagram Reel' : 'YouTube Short'),
        subtitleLine: v.subtitleLine || `${v.title || 'AI Story Video'} • Watch on channel`
      }));
    return [...liveWithMedia, ...BUILTIN_HOME_VIDEO_TYPES];
  }

  function startCollageCardAnimation(cardEl, vid) {
    const mediaBox = cardEl.querySelector('.home-collage-media');
    if (!mediaBox) return;

    const ytId = String(vid.platform || '').toLowerCase() === 'youtube' ? extractYouTubeId(vid.instagram_url) : '';
    const hasVideo = Boolean((vid.preview_video_url && isSafeMediaUrl(vid.preview_video_url)) || ytId);
    if (!hasVideo) {
      // Static showcase preview image: do nothing on click so image never disappears or turns black
      return;
    }

    // Stop any other running collage animation
    document.querySelectorAll('.home-collage-card.is-playing').forEach(el => {
      if (el !== cardEl) el.classList.remove('is-playing');
    });
    stopHomeDemoAnimation();

    if (cardEl.classList.contains('is-playing')) {
      renderHomeShowcaseStage();
      return;
    }

    $('homeVideoCollage')?.classList.add('has-playing');
    if (vid.preview_video_url && isSafeMediaUrl(vid.preview_video_url)) {
      mediaBox.innerHTML = '';
      const vEl = document.createElement('video');
      vEl.src = vid.preview_video_url;
      vEl.autoplay = true;
      vEl.loop = true;
      vEl.muted = false;
      vEl.controls = true;
      vEl.playsInline = true;
      vEl.onclick = ev => ev.stopPropagation();
      mediaBox.appendChild(vEl);
      cardEl.classList.add('is-playing');
      return;
    }
    if (ytId) {
      mediaBox.innerHTML = '';
      const ifr = document.createElement('iframe');
      ifr.src = `https://www.youtube.com/embed/${encodeURIComponent(ytId)}?autoplay=1&rel=0`;
      ifr.allow = 'autoplay; encrypted-media; picture-in-picture';
      ifr.allowFullscreen = true;
      mediaBox.appendChild(ifr);
      cardEl.classList.add('is-playing');
    }
  }

  function buildCollageCard(vid, ratioClass) {
    const vPlat = String(vid.platform || 'youtube').toLowerCase();
    const ytId = vPlat === 'youtube' ? extractYouTubeId(vid.instagram_url) : '';
    const resolvedThumb = (vid.thumb_url && isSafeMediaUrl(vid.thumb_url))
      ? vid.thumb_url
      : (ytId ? `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg` : '');

    const card = document.createElement('div');
    card.className = `home-collage-card ${ratioClass}`;
    const hasVideo = Boolean((vid.preview_video_url && isSafeMediaUrl(vid.preview_video_url)) || ytId);
    if (!hasVideo) card.classList.add('is-static-preview');
    card.title = vid.title || 'Story Preview';

    const media = document.createElement('div');
    media.className = 'home-collage-media';
    const fallbackArt = makeSvgCardFallback(vid, ratioClass === 'ratio-tall');
    if (vid.preview_video_url && isSafeMediaUrl(vid.preview_video_url)) {
      const vEl = document.createElement('video');
      vEl.src = vid.preview_video_url;
      vEl.autoplay = true;
      vEl.loop = true;
      vEl.muted = true;
      vEl.playsInline = true;
      media.appendChild(vEl);
    } else {
      const img = document.createElement('img');
      const bustedThumb = resolvedThumb && resolvedThumb.startsWith('/static/showcase/')
        ? `${resolvedThumb}?v=20261224_16`
        : resolvedThumb;
      img.src = bustedThumb || fallbackArt;
      img.alt = vid.title || 'Video preview';
      img.loading = 'eager';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.onerror = () => {
        if (img.src !== fallbackArt) img.src = fallbackArt;
      };
      media.appendChild(img);
    }

    const playBtn = document.createElement('div');
    playBtn.className = 'home-collage-play';
    playBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="7 4 20 12 7 20 7 4"/></svg>';

    const overlay = document.createElement('div');
    overlay.className = 'home-collage-overlay';
    const titleEl = document.createElement('div');
    titleEl.className = 'home-collage-title';
    titleEl.textContent = vid.title || 'AI Story Video';
    const tagEl = document.createElement('div');
    tagEl.className = 'home-collage-tag';
    tagEl.textContent = vid.category || (ratioClass === 'ratio-tall' ? '9:16 Reel' : '16:9 Video');
    overlay.append(titleEl, tagEl);

    card.append(media, playBtn, overlay);
    card.onclick = () => {
      if (!hasVideo) return;
      startCollageCardAnimation(card, vid);
    };
    return card;
  }

  function buildCollageTrack(items, ratios) {
    const grp = document.createElement('div');
    grp.className = 'home-collage-track-group';
    items.forEach((vid, i) => {
      grp.appendChild(buildCollageCard(vid, vid.ratioClass || ratios[i % ratios.length]));
    });
    return grp;
  }

  let collageScrollState = {
    rafId: null,
    lastTs: 0,
    offsets: [0, 75, 35]
  };

  function startCollageScrollEngine() {
    if (collageScrollState.rafId) return;
    const collage = $('homeVideoCollage');
    const cols = [$('homeCollageLeft'), $('homeCollageRight'), $('homeCollageThird')];
    if (!collage || !cols[0] || !cols[1]) return;

    const wrapOffset = (val, halfH) => {
      if (!halfH || halfH <= 0) return 0;
      return ((val % halfH) + halfH) % halfH;
    };

    const applyTransforms = () => {
      cols.forEach((col, i) => {
        if (!col) return;
        col.style.transform = `translate3d(0, -${collageScrollState.offsets[i].toFixed(2)}px, 0)`;
      });
    };

    const speeds = [24, 19, 28];
    const tick = now => {
      collageScrollState.rafId = requestAnimationFrame(tick);
      if ($('homeAuthView')?.classList.contains('hidden')) return;
      if (collage.classList.contains('has-playing')) {
        collageScrollState.lastTs = now;
        return;
      }
      const dt = collageScrollState.lastTs ? Math.min(0.05, (now - collageScrollState.lastTs) / 1000) : 0.016;
      collageScrollState.lastTs = now;

      cols.forEach((col, i) => {
        if (!col || !col.firstElementChild) return;
        const halfH = col.firstElementChild.offsetHeight;
        collageScrollState.offsets[i] = wrapOffset(collageScrollState.offsets[i] + speeds[i] * dt, halfH);
      });
      applyTransforms();
    };
    collageScrollState.rafId = requestAnimationFrame(tick);

    if (!collage.dataset.wheelBound) {
      collage.dataset.wheelBound = '1';
      collage.addEventListener('wheel', e => {
        e.preventDefault();
        cols.forEach((col, i) => {
          if (!col || !col.firstElementChild) return;
          const halfH = col.firstElementChild.offsetHeight;
          collageScrollState.offsets[i] = wrapOffset(collageScrollState.offsets[i] + e.deltaY * 0.78, halfH);
        });
        applyTransforms();
      }, { passive: false });
      let touchLastY = 0;
      collage.addEventListener('touchstart', e => {
        if (e.touches && e.touches[0]) touchLastY = e.touches[0].clientY;
      }, { passive: true });
      collage.addEventListener('touchmove', e => {
        if (!e.touches || !e.touches[0]) return;
        const curY = e.touches[0].clientY;
        const dy = touchLastY - curY;
        touchLastY = curY;
        cols.forEach((col, i) => {
          if (!col || !col.firstElementChild) return;
          const halfH = col.firstElementChild.offsetHeight;
          collageScrollState.offsets[i] = wrapOffset(collageScrollState.offsets[i] + dy * 1.05, halfH);
        });
        applyTransforms();
      }, { passive: true });
    }
  }

  function renderHomeShowcaseStage() {
    stopHomeDemoAnimation();
    $('homeVideoCollage')?.classList.remove('has-playing');
    const c1 = $('homeCollageLeft');
    const c2 = $('homeCollageRight');
    const c3 = $('homeCollageThird');
    if (!c1 || !c2) return;
    c1.innerHTML = '';
    c2.innerHTML = '';
    if (c3) c3.innerHTML = '';

    const pool = getHomeShowcasePool();
    const colsData = [[], [], []];
    pool.forEach((vid, idx) => {
      colsData[idx % (c3 ? 3 : 2)].push(vid);
    });

    const colRatios = [
      ['ratio-tall', 'ratio-square', 'ratio-tall', 'ratio-wide'],
      ['ratio-square', 'ratio-tall', 'ratio-wide', 'ratio-tall'],
      ['ratio-tall', 'ratio-wide', 'ratio-tall', 'ratio-square']
    ];
    [c1, c2, c3].forEach((colEl, idx) => {
      if (!colEl || !colsData[idx].length) return;
      colEl.append(
        buildCollageTrack(colsData[idx], colRatios[idx]),
        buildCollageTrack(colsData[idx], colRatios[idx])
      );
    });
    startCollageScrollEngine();
  }

  function renderShowcaseVideosLoop() {
    const missing1 = renderShowcaseVideosInto($('showcaseVideosGrid'), $('showcasePrevLoopBtn'), $('showcaseNextLoopBtn'));
    renderHomeShowcaseStage();
    const homeVisible = $('homeAuthView') && !$('homeAuthView').classList.contains('hidden');
    const modalOpen = $('socialShowcaseModal') && !$('socialShowcaseModal').classList.contains('hidden');
    if ((homeVisible || modalOpen) && missing1 && !socialThumbRetryTimer) {
      socialThumbRetryTimer = setTimeout(() => {
        socialThumbRetryTimer = null;
        const stillHome = $('homeAuthView') && !$('homeAuthView').classList.contains('hidden');
        const stillModal = $('socialShowcaseModal') && !$('socialShowcaseModal').classList.contains('hidden');
        if (stillHome || stillModal) {
          loadPublicSocialShowcase();
        }
      }, 2500);
    }
  }

  function renderShowcasePlatformTabsInto(box) {
    if (!box) return;
    box.innerHTML = '';

    const validLinks = showcaseState.links.filter(item => isSafeExternalUrl(item?.url));
    const displayList = validLinks.length
      ? validLinks
      : [
          { platform: 'youtube', name: 'YouTube', handle: '@zuppo.ai4', url: 'https://www.youtube.com/@zuppo.ai4' },
          { platform: 'instagram', name: 'Instagram', handle: '@zuppo.ai4', url: 'https://www.instagram.com/zuppo.ai4/' }
        ];

    displayList.forEach(item => {
      const pKey = String(item.platform || 'youtube').toLowerCase();
      const isSelected = showcaseState.platform === pKey;

      const card = document.createElement('div');
      card.className = `showcase-plat-tab ${isSelected ? 'active' : ''} ${pKey === 'youtube' ? 'is-yt' : (pKey === 'instagram' ? 'is-ig' : '')}`;
      card.role = 'button';
      card.tabIndex = 0;
      card.onclick = () => {
        showcaseState.platform = pKey === 'youtube' || pKey === 'instagram' ? pKey : showcaseState.platform;
        showcaseState.offset = 0;
        homeShowcaseIdx = 0;
        renderShowcasePlatformTabs();
        renderShowcaseVideosLoop();
      };

      const left = document.createElement('div');
      left.className = 'showcase-soc-left';
      const ico = document.createElement('div');
      ico.className = 'showcase-brand-svg';
      ico.innerHTML = getSocialBrandSvg(pKey);

      const txt = document.createElement('div');
      txt.className = 'showcase-soc-txt';
      const nameEl = document.createElement('div');
      nameEl.className = 'showcase-soc-name';
      nameEl.textContent = item.name || (pKey === 'youtube' ? 'YouTube' : 'Instagram');
      if (item.handle) {
        const hSpan = document.createElement('span');
        hSpan.className = 'showcase-soc-handle';
        hSpan.textContent = item.handle;
        nameEl.appendChild(hSpan);
      }
      txt.appendChild(nameEl);
      left.append(ico, txt);

      const visitA = document.createElement('a');
      visitA.className = 'showcase-soc-cta';
      visitA.href = item.url;
      visitA.target = '_blank';
      visitA.rel = 'noopener noreferrer';
      visitA.textContent = pKey === 'youtube' ? 'Open YT ↗' : (pKey === 'instagram' ? 'Open IG ↗' : 'Visit ↗');
      visitA.onclick = ev => ev.stopPropagation();

      card.append(left, visitA);
      box.appendChild(card);
    });
  }

  function renderShowcasePlatformTabs() {
    renderShowcasePlatformTabsInto($('studioShowcaseLinks'));
    renderShowcasePlatformTabsInto($('homeShowcaseLinks'));
  }

  function stepShowcaseLoop(delta) {
    const plat = showcaseState.platform || 'youtube';
    const allValid = showcaseState.videos.filter(v => isSafeExternalUrl(v?.instagram_url));
    const pool = allValid.filter(v => String(v.platform || 'instagram').toLowerCase() === plat);
    if (!pool.length) return;
    showcaseState.offset = ((showcaseState.offset + delta) % pool.length + pool.length) % pool.length;
    renderShowcaseVideosLoop();
  }

  if ($('showcasePrevLoopBtn')) $('showcasePrevLoopBtn').onclick = () => stepShowcaseLoop(-3);
  if ($('showcaseNextLoopBtn')) $('showcaseNextLoopBtn').onclick = () => stepShowcaseLoop(3);
  if ($('homeShowcasePrevBtn')) {
    $('homeShowcasePrevBtn').onclick = () => {
      const len = getHomeShowcasePool().length || 1;
      homeShowcaseIdx = (homeShowcaseIdx - 1 + len) % len;
      renderHomeShowcaseStage();
    };
  }
  if ($('homeShowcaseNextBtn')) {
    $('homeShowcaseNextBtn').onclick = () => {
      const len = getHomeShowcasePool().length || 1;
      homeShowcaseIdx = (homeShowcaseIdx + 1) % len;
      renderHomeShowcaseStage();
    };
  }
  if ($('homePlayerPlayBtn')) $('homePlayerPlayBtn').onclick = () => playCurrentHomeShowcaseVideo();
  if ($('homePlayerBarPlayBtn')) $('homePlayerBarPlayBtn').onclick = () => playCurrentHomeShowcaseVideo();
  if ($('homeThumbScrollNextBtn') && $('homeShowcaseVideosGrid')) {
    $('homeThumbScrollNextBtn').onclick = () => {
      const g = $('homeShowcaseVideosGrid');
      const isRow = window.getComputedStyle(g).flexDirection === 'row';
      g.scrollBy(isRow ? { left: 220, behavior: 'smooth' } : { top: 140, behavior: 'smooth' });
    };
  }
  if ($('homePlayerShareBtn')) {
    $('homePlayerShareBtn').onclick = async () => {
      const url = $('homePlayerWatchLink')?.href || window.location.href;
      try { await navigator.clipboard.writeText(url); } catch {}
    };
  }
  if ($('homeNavFeatBtn') && $('homeFeaturesBar')) {
    $('homeNavFeatBtn').onclick = () => $('homeFeaturesBar').scrollIntoView({ behavior: 'smooth' });
  }
  if ($('homeNavHelpBtn')) {
    $('homeNavHelpBtn').onclick = () => $('waFloatChatBox')?.classList.remove('hidden');
  }
  if ($('openWaAccessIdBtn')) {
    $('openWaAccessIdBtn').onclick = () => $('waFloatChatBox')?.classList.remove('hidden');
  }
  if ($('mobileAuthCloseBtn')) {
    $('mobileAuthCloseBtn').onclick = () => {
      $('homeAuthView')?.classList.add('mobile-auth-dismissed');
    };
  }
  if ($('mobileHomeLoginBtn')) {
    $('mobileHomeLoginBtn').onclick = () => {
      $('homeAuthView')?.classList.remove('mobile-auth-dismissed');
    };
  }
  if ($('homeLoginPane')) {
    $('homeLoginPane').addEventListener('click', e => {
      if (e.target === $('homeLoginPane') && window.innerWidth <= 980) {
        $('homeAuthView')?.classList.add('mobile-auth-dismissed');
      }
    });
  }

  function renderSocialShowcase(meta, links, featuredVideos = []) {
    const titleTxt = meta?.title || 'Follow on Social Media';
    const subTxt = meta?.subtitle || 'Watch our latest AI videos & reels directly from our official channels.';
    if ($('studioShowcaseTitle')) $('studioShowcaseTitle').textContent = titleTxt;
    if ($('studioShowcaseSubtitle')) $('studioShowcaseSubtitle').textContent = subTxt;
    showcaseState.links = Array.isArray(links) ? links : [];
    showcaseState.videos = Array.isArray(featuredVideos) ? featuredVideos : [];
    renderShowcasePlatformTabs();
    renderShowcaseVideosLoop();
  }

  async function loadPublicSocialShowcase() {
    try {
      const res = await apiJson('/api/public/socials');
      renderSocialShowcase(res.creator_showcase || {}, res.social_links || [], res.featured_videos || []);
    } catch {}
  }
  if ($('openGuideFromMenuBtn')) {
    $('openGuideFromMenuBtn').onclick = () => {
      $('userDropdown')?.classList.add('hidden');
      openProfileHub('guide');
    };
  }
  if ($('openSitesFromMenuBtn')) {
    $('openSitesFromMenuBtn').onclick = () => {
      $('userDropdown')?.classList.add('hidden');
      openProfileHub('links');
    };
  }
  if ($('openQuickApiFromMenuBtn')) {
    $('openQuickApiFromMenuBtn').onclick = () => {
      $('userDropdown')?.classList.add('hidden');
      openQuickApiKeyModal();
    };
  }

  document.querySelectorAll('.emoji-pick-chip').forEach(btn => {
    btn.onclick = () => {
      if ($('userLinkIconInput')) $('userLinkIconInput').value = btn.dataset.emoji || '🔗';
    };
  });

  async function submitNewUserLink() {
    const title = ($('userLinkTitleInput')?.value || '').trim();
    const url = ($('userLinkUrlInput')?.value || '').trim();
    const icon = ($('userLinkIconInput')?.value || '🔗').trim();
    const stEl = $('userLinksStatusLog');
    if (!title || !url) {
      setStatusLog(stEl, 'Please enter both Site Name and Site URL.', 'error', 4000);
      return;
    }
    if ($('addUserLinkBtn')) $('addUserLinkBtn').disabled = true;
    try {
      const res = await apiJson('/api/links/user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, url, icon })
      });
      state.userLinks = res.user_links || [];
      saveUserLinksVault(state.userLinks);
      if ($('userLinkTitleInput')) $('userLinkTitleInput').value = '';
      if ($('userLinkUrlInput')) $('userLinkUrlInput').value = '';
      renderProfileLinks();
      setStatusLog(stEl, `✓ Added "${res.link.title}" to your personal sites!`, 'ok', 3500);
    } catch (err) {
      setStatusLog(stEl, err.message || 'Could not add site.', 'error', 5000);
    } finally {
      if ($('addUserLinkBtn')) $('addUserLinkBtn').disabled = false;
    }
  }
  if ($('addUserLinkBtn')) $('addUserLinkBtn').onclick = submitNewUserLink;
  if ($('userLinkUrlInput')) {
    $('userLinkUrlInput').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); submitNewUserLink(); }
    });
  }

  function openUnlockPremiumModal() {
    if ($('premiumCodeInput')) $('premiumCodeInput').value = '';
    if ($('premiumCodeStatus')) {
      $('premiumCodeStatus').textContent = '';
      $('premiumCodeStatus').classList.add('hidden');
    }
    $('unlockPremiumModal')?.classList.remove('hidden');
    setTimeout(() => $('premiumCodeInput')?.focus(), 50);
  }

  function closeUnlockPremiumModal() {
    $('unlockPremiumModal')?.classList.add('hidden');
  }

  let switchModalTimer = null;
  function showAdminApiSwitchNotice(customMsg = '') {
    const m = $('adminApiSwitchModal');
    if (!m) return;
    if ($('adminApiSwitchMsg')) {
      $('adminApiSwitchMsg').textContent = customMsg ||
        'Your API limit has ended. Starting automatically with Admin API — your video continues seamlessly without errors.';
    }
    m.classList.remove('hidden');
    if (switchModalTimer) clearTimeout(switchModalTimer);
    switchModalTimer = setTimeout(() => m.classList.add('hidden'), 10000);
  }

  if ($('dismissAdminSwitchBtn')) {
    $('dismissAdminSwitchBtn').onclick = () => {
      if (switchModalTimer) { clearTimeout(switchModalTimer); switchModalTimer = null; }
      $('adminApiSwitchModal')?.classList.add('hidden');
    };
  }
  if ($('closeUnlockPremiumBtn')) $('closeUnlockPremiumBtn').onclick = closeUnlockPremiumModal;
  if ($('cancelPremiumCodeBtn')) $('cancelPremiumCodeBtn').onclick = closeUnlockPremiumModal;
  if ($('userQuotaPill')) {
    $('userQuotaPill').onclick = () => {
      const hasPrem = state.isAdmin || state.plan === 'premium' || (state.styleAccess || []).includes('premium');
      if (!hasPrem) openUnlockPremiumModal();
    };
  }
  async function submitPremiumCodeRedeem() {
    const rawCode = ($('premiumCodeInput')?.value || '').trim();
    const stEl = $('premiumCodeStatus');
    if (rawCode.length < 4) {
      if (stEl) setStatusLog(stEl, 'Please enter a valid Premium Code / PIN provided by Admin.', 'error');
      return;
    }
    const btn = $('submitPremiumCodeBtn');
    if (btn) btn.disabled = true;
    try {
      const res = await apiJson('/api/plan/redeem-premium-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: rawCode })
      });
      state.plan = 'premium';
      state.styleAccess = res.style_access || ['classic_2d', 'premium'];
      state.styleTier = 'premium';
      if (res.quota) renderQuotaPill(res.quota);
      syncStyleTierUI();
      closeUnlockPremiumModal();
      setStatusLog($('promptStatusLog'), res.message || 'Premium unlocked! All styles & 10 downloads/day are now active.', 'ok', 6000);
    } catch (err) {
      if (stEl) setStatusLog(stEl, err.message || 'Invalid or expired Premium code. Please contact Admin.', 'error');
    } finally {
      if (btn) btn.disabled = false;
    }
  }
  if ($('submitPremiumCodeBtn')) $('submitPremiumCodeBtn').onclick = submitPremiumCodeRedeem;
  if ($('premiumCodeInput')) {
    $('premiumCodeInput').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); submitPremiumCodeRedeem(); }
    });
  }

  if ($('tierClassicBtn')) {
    $('tierClassicBtn').onclick = () => {
      state.styleTier = '2d_classic';
      syncStyleTierUI();
    };
  }
  if ($('tier3dClayBtn')) {
    $('tier3dClayBtn').onclick = () => {
      state.styleTier = '3d_clay';
      syncStyleTierUI();
    };
  }
  if ($('tierPremiumBtn')) {
    $('tierPremiumBtn').onclick = () => {
      const hasPremium = Boolean(
        state.isAdmin ||
        state.plan === 'premium' ||
        (Array.isArray(state.styleAccess) && state.styleAccess.includes('premium'))
      );
      if (!hasPremium) {
        syncStyleTierUI();
        openUnlockPremiumModal();
        return;
      }
      state.styleTier = 'premium';
      syncStyleTierUI();
    };
  }

  function showHomeAuthView() {
    state.user = null;
    state.accessVerified = false;
    state.isAdmin = false;
    hideAccessGate();
    $('homeAuthView').classList.remove('hidden', 'mobile-auth-dismissed');
    $('studioView').classList.add('hidden');
  }

  async function enterStudioWorkspace(user) {
    if (!state.accessVerified) {
      showAccessGate(user);
      return;
    }
    state.user = user;
    stopHomeDemoAnimation();
    hideAccessGate();
    $('homeAuthView').classList.add('hidden');
    $('studioView').classList.remove('hidden');
    setHeaderVideoTitle('');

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
      const el = $('storyPromptInput');
      if (!el.dataset.boundResize) {
        el.dataset.boundResize = '1';
        el.addEventListener('input', () => {
          savePromptDraft();
          autoResizePrompt();
        });
      }
    }
    autoResizePrompt();
    await Promise.all([loadModelCatalog(), loadRunsHistory(), loadQuickLinks(), loadPublicSocialShowcase()]);
    await initPersistentRecentChats();
    maybeRunFirstTimeOnboarding(user);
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
      clearSessionMeta();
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

  if ($('toggleLoginPwBtn') && $('loginPasswordInput')) {
    $('toggleLoginPwBtn').onclick = () => {
      const inp = $('loginPasswordInput');
      inp.type = inp.type === 'password' ? 'text' : 'password';
    };
  }

  if ($('emailAuthForm')) {
    $('emailAuthForm').addEventListener('submit', async e => {
      e.preventDefault();
      const email = ($('loginEmailInput')?.value || '').trim();
      const password = $('loginPasswordInput')?.value || '';
      const errBox = $('homeAuthError');
      const btn = $('emailLoginSubmitBtn');
      if (errBox) errBox.classList.add('hidden');
      if (btn) { btn.disabled = true; btn.textContent = 'Signing in...'; }
      try {
        await apiJson('/api/auth/email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password })
        });
        await checkAuthAndBoot();
      } catch (err) {
        if (errBox) {
          errBox.textContent = err.message || 'Sign in failed.';
          errBox.classList.remove('hidden');
        }
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Continue with Email'; }
      }
    });
  }

  $('logoutBtn').onclick = async () => {
    $('userDropdown').classList.add('hidden');
    clearSessionMeta();
    await apiJson('/api/auth/logout', { method: 'POST' }).catch(() => {});
    state.runs = [];
    state.adminLinks = [];
    state.userLinks = [];
    state.onboardingShownThisSession = false;
    renderAdminRailLinks();
    state.activeRunId = null;
    state.hasActiveVideo = false;
    setHeaderVideoTitle('');
    state.lastGeneratedStory = '';
    state.lastGeneratedPrompt = '';
    clearTransientComposerAttachments(true);
    resetAiDirectorFeed();
    state.accessVerified = false;
    state.isAdmin = false;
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
    let savedVal = '';
    try { savedVal = localStorage.getItem('zuppo_selected_model_v1') || ''; } catch {}
    const prevVal = sel.value || savedVal || '';
    sel.innerHTML = '';

    const orderedProviders = [...state.providers].sort((a, b) => {
      const rank = p => (p.connected && p.id !== 'zuppo_local') ? 0 : (p.id === 'zuppo_local' ? 1 : 2);
      return rank(a) - rank(b);
    });

    let matchedPrev = false;
    orderedProviders.forEach(p => {
      // Show optional Cerebras / Mistral only when connected or models discovered
      if ((p.id === 'cerebras' || p.id === 'mistral') && !p.connected && !(p.models && p.models.length)) {
        return;
      }
      const grp = document.createElement('optgroup');
      const statusTxt = p.connected
        ? (p.source === 'local' ? 'Unlimited ✓' : (p.source === 'saved' ? 'Your Key ✓' : (p.source === 'google_oauth' ? 'Google OAuth ✓' : 'Server Pool ✓')))
        : (p.is_free_tier === false ? 'Paid API Key Required' : 'Add Key / Refresh');
      grp.label = `${p.name} (${statusTxt})`;

      const mods = Array.isArray(p.models) ? p.models : [];
      if (!mods.length) {
        const emptyOpt = document.createElement('option');
        emptyOpt.value = `${p.id}::`;
        emptyOpt.textContent = p.connected
          ? '⏳ Auto-discovering models...'
          : `🔒 Add ${p.badge} Key to Discover Active Models`;
        emptyOpt.disabled = !p.connected;
        if (prevVal && emptyOpt.value === prevVal) matchedPrev = true;
        grp.appendChild(emptyOpt);
      } else {
        mods.forEach(m => {
          const opt = document.createElement('option');
          opt.value = `${p.id}::${m}`;
          opt.textContent = `${p.connected ? '' : '🔒 '}${m}`;
          opt.title = `${p.badge}: ${m}`;
          if (prevVal && opt.value === prevVal) matchedPrev = true;
          grp.appendChild(opt);
        });
      }

      sel.appendChild(grp);
    });

    if (matchedPrev) {
      sel.value = prevVal;
    } else {
      const firstReady = orderedProviders.find(p => p.connected && p.models && p.models.length) || orderedProviders[0];
      if (firstReady && firstReady.models && firstReady.models.length) {
        const preferredM = (firstReady.selected_model && firstReady.models.includes(firstReady.selected_model))
          ? firstReady.selected_model
          : firstReady.models[0];
        sel.value = `${firstReady.id}::${preferredM}`;
      }
    }
    syncSelectedModelState();
  }

  function syncSelectedModelState() {
    const val = $('unifiedModelSelect').value || 'gemini::gemini-3.5-flash';
    try { localStorage.setItem('zuppo_selected_model_v1', val); } catch {}
    const [prov, mod] = val.split('::');
    state.selectedProvider = prov || 'gemini';
    state.selectedModel = mod || '';
    updateSidebarModelLabel();
    const greet = $('aiDirectorFeed')?.querySelector('.ai-empty-greet span:last-child');
    if (greet) {
      greet.textContent = `Ask ${getReadableModelLabel()} anything, paste your story, or generate a video.`;
    }
  }

  $('unifiedModelSelect').onchange = syncSelectedModelState;

  function getActiveModelPayload() {
    return { provider: state.selectedProvider, model: state.selectedModel };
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
      $('storyPromptInput')?.focus();
    };
  }

  if ($('editHeaderTitleBtn')) {
    $('editHeaderTitleBtn').onclick = () => {
      if (!state.activeVideoTitle && !state.hasActiveVideo) return;
      const next = window.prompt('Video Title:', state.activeVideoTitle || '');
      if (next !== null && next.trim()) {
        const clean = next.trim();
        setHeaderVideoTitle(clean);
        if (state.activeRunId) {
          const runObj = (state.runs || []).find(r => r.run_id === state.activeRunId);
          if (runObj) runObj.title = clean;
          const opt = Array.from($('historySelect')?.options || []).find(o => o.value === state.activeRunId);
          if (opt && runObj) opt.textContent = `${clean.slice(0, 28)} (${runObj.duration || 0}s)`;
        }
      }
    };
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
      chip.className = `ref-chip${item.uploading ? ' is-uploading' : ''}`;
      chip.title = item.name || 'Attached media';

      const thumb = document.createElement('div');
      thumb.className = 'ref-chip-thumb';
      if (item.thumbUrl) {
        const img = document.createElement('img');
        img.src = item.thumbUrl;
        img.alt = item.name || 'media';
        thumb.appendChild(img);
      } else if (item.kind === 'video' && item.videoObjUrl) {
        const vid = document.createElement('video');
        vid.src = item.videoObjUrl;
        vid.muted = true;
        vid.playsInline = true;
        vid.preload = 'metadata';
        vid.onloadeddata = () => {
          try { vid.currentTime = Math.min(0.2, (vid.duration || 1) * 0.1); } catch {}
        };
        thumb.appendChild(vid);
      } else {
        const ico = document.createElement('span');
        ico.textContent = item.kind === 'video' ? '🎞' : '🖼';
        thumb.appendChild(ico);
      }
      if (item.kind === 'video') {
        const play = document.createElement('span');
        play.className = 'ref-chip-play';
        play.textContent = '▶';
        thumb.appendChild(play);
      }
      chip.appendChild(thumb);

      const meta = document.createElement('div');
      meta.className = 'ref-chip-meta';
      const nm = document.createElement('span');
      nm.className = 'ref-chip-name';
      nm.textContent = item.name || (item.kind === 'video' ? 'Video' : 'Image');
      nm.title = item.name || '';
      const sub = document.createElement('span');
      sub.className = 'ref-chip-sub';
      if (item.uploading) {
        sub.textContent = 'Uploading...';
      } else if (item.kind === 'video') {
        sub.textContent = item.durationSec ? `Video • ${Math.round(item.durationSec)}s` : 'Video ready';
      } else {
        sub.textContent = 'Image ready';
      }
      meta.append(nm, sub);
      chip.appendChild(meta);

      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'ref-chip-del';
      del.textContent = '×';
      del.title = 'Remove';
      del.onclick = () => {
        if (item.thumbUrl && item.thumbUrl.startsWith('blob:')) {
          try { URL.revokeObjectURL(item.thumbUrl); } catch {}
        }
        if (item.videoObjUrl) {
          try { URL.revokeObjectURL(item.videoObjUrl); } catch {}
        }
        const rmIdx = state.attachedMediaRefs.indexOf(item);
        if (rmIdx >= 0) state.attachedMediaRefs.splice(rmIdx, 1);
        renderRefMediaStrip();
        updateDetectedIntentUI();
      };
      chip.appendChild(del);
      strip.appendChild(chip);
    });
  }

  async function extractBrowserVideoKeyframes(file, maxFrames = 8) {
    const out = { durationSec: 0, keyframes: [], thumbUrl: '' };
    if (!file || !file.type.startsWith('video/')) return out;
    const objUrl = URL.createObjectURL(file);
    try {
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.src = objUrl;

      await new Promise((resolve, reject) => {
        const tm = setTimeout(() => reject(new Error('metadata timeout')), 3500);
        video.onloadedmetadata = () => { clearTimeout(tm); resolve(); };
        video.onerror = () => { clearTimeout(tm); reject(new Error('video decode unsupported')); };
      });

      const dur = Number.isFinite(video.duration) && video.duration > 0 ? Math.min(120, video.duration) : 0;
      out.durationSec = dur;
      if (!dur || !video.videoWidth || !video.videoHeight) return out;

      const targetW = Math.min(360, video.videoWidth);
      const targetH = Math.max(2, Math.round((targetW / video.videoWidth) * video.videoHeight / 2) * 2);
      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return out;

      const count = Math.max(4, Math.min(maxFrames, 8));
      const startTs = Math.min(0.15, dur * 0.04);
      const endTs = Math.max(startTs + 0.1, dur - Math.min(0.25, dur * 0.05));
      const step = (endTs - startTs) / Math.max(1, count - 1);

      for (let i = 0; i < count; i++) {
        const ts = Number((startTs + i * step).toFixed(2));
        const seekOk = await new Promise(resolve => {
          let done = false;
          const finish = ok => { if (!done) { done = true; clearTimeout(stm); resolve(ok); } };
          const stm = setTimeout(() => finish(false), 900);
          video.onseeked = () => finish(true);
          try { video.currentTime = ts; } catch { finish(false); }
        });
        if (!seekOk) continue;
        ctx.drawImage(video, 0, 0, targetW, targetH);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
        const commaIdx = dataUrl.indexOf(',');
        if (commaIdx > 0) {
          out.keyframes.push({ ts, mime: 'image/jpeg', b64: dataUrl.slice(commaIdx + 1) });
          if (!out.thumbUrl) out.thumbUrl = dataUrl;
        }
      }
      return out;
    } catch {
      return out;
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  }

  async function addReferenceFiles(fileList) {
    const files = Array.from(fileList || []).filter(f => f && (f.type.startsWith('image/') || f.type.startsWith('video/')));
    if (!files.length) return;
    for (const file of files) {
      if (state.attachedMediaRefs.length >= 6) break;
      const isVideo = file.type.startsWith('video/');
      const tempItem = {
        ref_id: '',
        kind: isVideo ? 'video' : 'image',
        name: file.name || (isVideo ? 'video.mp4' : 'image.png'),
        thumbUrl: isVideo ? '' : URL.createObjectURL(file),
        videoObjUrl: isVideo ? URL.createObjectURL(file) : '',
        durationSec: 0,
        uploading: true
      };
      state.attachedMediaRefs.push(tempItem);
      renderRefMediaStrip();
      state.modeOverride = null;
      updateDetectedIntentUI();

      const uploadTask = (async () => {
        try {
          setStatusLog($('promptStatusLog'), `Preparing ${tempItem.name}...`);
          const fd = new FormData();
          fd.append('file', file, file.name || `screenshot_${Date.now()}.png`);
          if (isVideo) {
            const bk = await extractBrowserVideoKeyframes(file, 8);
            if (bk.durationSec > 0) {
              fd.append('duration_sec', String(bk.durationSec));
              tempItem.durationSec = bk.durationSec;
            }
            if (bk.keyframes.length) fd.append('keyframes_json', JSON.stringify(bk.keyframes));
            if (bk.thumbUrl) {
              tempItem.thumbUrl = bk.thumbUrl;
              renderRefMediaStrip();
            }
          }
          setStatusLog($('promptStatusLog'), `Uploading ${tempItem.name}...`);
          const uploaded = await apiJson('/api/studio/references', { method: 'POST', body: fd });
          if (!state.attachedMediaRefs.includes(tempItem)) return;
          tempItem.ref_id = uploaded.ref_id;
          tempItem.kind = uploaded.kind;
          tempItem.name = uploaded.display_name || tempItem.name;
          tempItem.uploading = false;
          renderRefMediaStrip();
          updateDetectedIntentUI();
          setStatusLog($('promptStatusLog'), `✓ Attached: ${tempItem.name} — press Enter or → to clone!`, 'ok', 3500);
        } catch (err) {
          const rmIdx = state.attachedMediaRefs.indexOf(tempItem);
          if (rmIdx >= 0) state.attachedMediaRefs.splice(rmIdx, 1);
          if (tempItem.thumbUrl && tempItem.thumbUrl.startsWith('blob:')) {
            try { URL.revokeObjectURL(tempItem.thumbUrl); } catch {}
          }
          if (tempItem.videoObjUrl) {
            try { URL.revokeObjectURL(tempItem.videoObjUrl); } catch {}
          }
          renderRefMediaStrip();
          updateDetectedIntentUI();
          setStatusLog($('promptStatusLog'), `Attach Error: ${err.message}`, 'error');
        }
      })();
      pendingUploadPromises.add(uploadTask);
      uploadTask.finally(() => pendingUploadPromises.delete(uploadTask));
      await uploadTask;
    }
  }

  if ($('attachRefMediaBtn') && $('attachRefMediaInput')) {
    $('attachRefMediaBtn').onclick = () => $('attachRefMediaInput').click();
    $('attachRefMediaInput').onchange = e => {
      addReferenceFiles(e.target.files);
      e.target.value = '';
    };
  }

  if ($('storyPromptInput')) {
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
  }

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
      if ($('storyPromptInput')) $('storyPromptInput').value = SAMPLE_PROMPTS[key];
      if (key === 'horror3dPbr') {
        state.styleTier = '3d_clay';
        syncStyleTierUI();
      }
      state.modeOverride = 'new';
      updateDetectedIntentUI();
      autoResizePrompt();
      $('composerSettingsDropdown')?.classList.add('hidden');
    }
    $('samplePromptSelect').value = '';
  };

  $('historySelect').onchange = async () => {
    const rid = $('historySelect').value;
    if (!rid) return;
    $('composerSettingsDropdown')?.classList.add('hidden');
    const found = state.runs.find(r => r.run_id === rid);
    if (found) loadPreviewRun(found);
    try {
      const bp = await apiJson(`/api/studio/runs/${rid}/blueprint`);
      if (bp && bp.run_id) {
        state.activeRunId = bp.run_id;
        state.hasActiveVideo = true;
        setHeaderVideoTitle(bp.title || bp.story_meta?.title || found?.title || '');
        state.canUndo = Boolean(bp.can_undo);
        state.canRedo = Boolean(bp.can_redo);
        updateDetectedVideoCharacters(bp.story_meta);
        updateDetectedIntentUI();
        updateHistoryButtonsUI();
      }
    } catch {}
  };

  // =========================================================================
  // 2D. UNIVERSAL FULL-BODY CHARACTER LIBRARY + CUSTOM CREATOR
  // =========================================================================
  const BUILTIN_CHARACTER_PRESETS = [
    // Everyday People
    { id: 'casual_male_aarav', category: 'people', name: 'Aarav (Casual Man)', species: 'human', palette: { skin: '#e5a773', top: '#2563eb', bottom: '#1e293b', hair: '#1a1412' }, traits: [] },
    { id: 'casual_female_ananya', category: 'people', name: 'Ananya (Casual Woman)', species: 'human', palette: { skin: '#f0b884', top: '#ec4899', bottom: '#334155', hair: '#1a1412' }, traits: ['long_hair'] },
    { id: 'office_man_rohan', category: 'people', name: 'Rohan (Office Man)', species: 'human', palette: { skin: '#e2a36e', top: '#0284c7', bottom: '#0f172a', hair: '#1a1412' }, traits: ['suit_tie'] },
    { id: 'office_woman_priya', category: 'people', name: 'Priya (Office Woman)', species: 'human', palette: { skin: '#ecc090', top: '#7c3aed', bottom: '#1e293b', hair: '#1a1412' }, traits: ['bun', 'glasses'] },
    { id: 'college_boy_kabir', category: 'people', name: 'Kabir (College Boy)', species: 'human', palette: { skin: '#dda26e', top: '#0ea5e9', bottom: '#1e293b', hair: '#1a1412' }, traits: ['hoodie', 'headphones'] },
    { id: 'college_girl_meera', category: 'people', name: 'Meera (College Girl)', species: 'human', palette: { skin: '#f4be86', top: '#f43f5e', bottom: '#334155', hair: '#1a1412' }, traits: ['headband', 'long_hair'] },
    { id: 'punjabi_man_paji', category: 'people', name: 'Paji (Punjabi Man)', species: 'human', palette: { skin: '#e2a36e', top: '#f59e0b', bottom: '#1e293b', hair: '#f97316' }, traits: ['turban', 'beard', 'moustache'] },
    { id: 'punjabi_woman_simran', category: 'people', name: 'Simran (Punjabi Woman)', species: 'human', palette: { skin: '#f0b884', top: '#10b981', bottom: '#047857', hair: '#1a1412' }, traits: ['dupatta', 'long_hair'] },
    { id: 'traditional_man_vikram', category: 'people', name: 'Vikram (Traditional Man)', species: 'human', palette: { skin: '#d89b66', top: '#f8fafc', bottom: '#e2e8f0', hair: '#1a1412' }, traits: ['moustache'] },
    { id: 'traditional_woman_kavya', category: 'people', name: 'Kavya (Traditional Woman)', species: 'human', palette: { skin: '#e8ad78', top: '#e11d48', bottom: '#facc15', hair: '#1a1412' }, traits: ['saree', 'bun'] },

    // Professions
    { id: 'doctor_arjun', category: 'professions', name: 'Dr. Arjun (Doctor)', species: 'human', palette: { skin: '#e8ad78', top: '#f8fafc', bottom: '#334155', hair: '#1a1412' }, traits: ['doctor_coat', 'stethoscope', 'glasses'] },
    { id: 'nurse_maya', category: 'professions', name: 'Nurse Maya', species: 'human', palette: { skin: '#f0b884', top: '#38bdf8', bottom: '#0284c7', hair: '#1a1412' }, traits: ['nurse_cap', 'bun'] },
    { id: 'police_officer', category: 'professions', name: 'Police Officer', species: 'human', palette: { skin: '#d89b66', top: '#92400e', bottom: '#78350f', hair: '#1a1412' }, traits: ['police_cap', 'moustache'] },
    { id: 'lawyer_verma', category: 'professions', name: 'Advocate Verma (Lawyer)', species: 'human', palette: { skin: '#e2a36e', top: '#111827', bottom: '#0f172a', hair: '#334155' }, traits: ['lawyer_robe', 'glasses'] },
    { id: 'chef_marco', category: 'professions', name: 'Chef Marco', species: 'human', palette: { skin: '#f2b880', top: '#f8fafc', bottom: '#1e293b', hair: '#451a03' }, traits: ['chef_hat', 'apron', 'moustache'] },
    { id: 'teacher_sharma', category: 'professions', name: 'Ms. Sharma (Teacher)', species: 'human', palette: { skin: '#e5a773', top: '#0d9488', bottom: '#facc15', hair: '#1a1412' }, traits: ['saree', 'glasses', 'book', 'bun'] },
    { id: 'engineer_sam', category: 'professions', name: 'Sam (Engineer)', species: 'human', palette: { skin: '#dda26e', top: '#ea580c', bottom: '#334155', hair: '#1a1412' }, traits: ['hard_hat', 'safety_vest'] },
    { id: 'businessman_kapoor', category: 'professions', name: 'Mr. Kapoor (Businessman)', species: 'human', palette: { skin: '#e5a773', top: '#1e293b', bottom: '#0f172a', hair: '#475569' }, traits: ['suit_tie', 'glasses'] },
    { id: 'delivery_ravi', category: 'professions', name: 'Ravi (Delivery Driver)', species: 'human', palette: { skin: '#d89b66', top: '#ef4444', bottom: '#1e293b', hair: '#1a1412' }, traits: ['cap', 'delivery_bag'] },
    { id: 'farmer_hari', category: 'professions', name: 'Hari (Farmer)', species: 'human', palette: { skin: '#d4945e', top: '#84cc16', bottom: '#475569', hair: '#1a1412' }, traits: ['turban', 'moustache'] },
    { id: 'reporter_neha', category: 'professions', name: 'Neha (Journalist)', species: 'human', palette: { skin: '#f0b884', top: '#4f46e5', bottom: '#1e293b', hair: '#1a1412' }, traits: ['mic', 'long_hair'] },
    { id: 'scientist_leo', category: 'professions', name: 'Dr. Leo (Scientist)', species: 'human', palette: { skin: '#e8ad78', top: '#f8fafc', bottom: '#475569', hair: '#94a3b8' }, traits: ['doctor_coat', 'glasses'] },
    { id: 'shopkeeper_gupta', category: 'professions', name: 'Mr. Gupta (Shopkeeper)', species: 'human', palette: { skin: '#e2a36e', top: '#facc15', bottom: '#334155', hair: '#1a1412' }, traits: ['apron', 'moustache'] },
    { id: 'mechanic_max', category: 'professions', name: 'Max (Mechanic)', species: 'human', palette: { skin: '#d89b66', top: '#1d4ed8', bottom: '#1e3a8a', hair: '#1a1412' }, traits: ['cap'] },

    // Seniors & Kids
    { id: 'grandfather', category: 'seniors_kids', name: 'Grandfather', species: 'human', palette: { skin: '#ecc090', top: '#cbd5e1', bottom: '#475569', hair: '#e2e8f0' }, traits: ['glasses', 'moustache', 'walking_stick'] },
    { id: 'grandmother', category: 'seniors_kids', name: 'Grandmother', species: 'human', palette: { skin: '#ecc090', top: '#c084fc', bottom: '#f3e8ff', hair: '#e2e8f0' }, traits: ['saree', 'bun', 'glasses'] },
    { id: 'young_boy', category: 'seniors_kids', name: 'Timmy (Young Boy)', species: 'human', palette: { skin: '#f2b880', top: '#22c55e', bottom: '#1d4ed8', hair: '#451a03' }, traits: ['cap'] },
    { id: 'young_girl', category: 'seniors_kids', name: 'Lily (Young Girl)', species: 'human', palette: { skin: '#f4be86', top: '#f472b6', bottom: '#db2777', hair: '#1a1412' }, traits: ['headband', 'long_hair'] },

    // Animals & Fantasy
    { id: 'animal_monkey', category: 'animals', name: 'Monkey', species: 'monkey', palette: { skin: '#f1c294', fur: '#8c5327', belly: '#f1c294', top: '#8c5327', bottom: '#633716', hair: '#633716' }, traits: ['curved_tail', 'round_ears'] },
    { id: 'animal_dog', category: 'animals', name: 'Dog', species: 'dog', palette: { skin: '#fde68a', fur: '#d97706', belly: '#fef3c7', top: '#d97706', bottom: '#92400e', hair: '#92400e' }, traits: [] },
    { id: 'animal_cat', category: 'animals', name: 'Cat', species: 'cat', palette: { skin: '#f8fafc', fur: '#94a3b8', belly: '#f1f5f9', top: '#94a3b8', bottom: '#64748b', hair: '#64748b' }, traits: [] },
    { id: 'animal_lion', category: 'animals', name: 'Lion', species: 'lion', palette: { skin: '#fde68a', fur: '#d97706', belly: '#fef3c7', top: '#d97706', bottom: '#92400e', hair: '#78350f' }, traits: [] },
    { id: 'animal_cow', category: 'animals', name: 'Cow', species: 'cow', palette: { skin: '#fecdd3', fur: '#f8fafc', belly: '#ffffff', top: '#f8fafc', bottom: '#1e293b', hair: '#1e293b' }, traits: [] },
    { id: 'animal_bird', category: 'animals', name: 'Bird', species: 'bird', palette: { skin: '#facc15', fur: '#38bdf8', belly: '#bae6fd', top: '#38bdf8', bottom: '#0284c7', hair: '#0284c7' }, traits: [] },
    { id: 'fantasy_ghost', category: 'animals', name: 'Friendly Ghost', species: 'ghost', palette: { skin: '#f8fafc', fur: '#e2e8f0', belly: '#f8fafc', top: '#e2e8f0', bottom: '#cbd5e1', hair: '#cbd5e1' }, traits: [] },
    { id: 'fantasy_robot', category: 'animals', name: 'Friendly Robot', species: 'robot', palette: { skin: '#38bdf8', fur: '#64748b', belly: '#94a3b8', top: '#475569', bottom: '#334155', hair: '#38bdf8' }, traits: [] },

    // 3D Clay & Horror-Comedy Characters
    { id: 'ghoonghat_blue', category: '3d_horror', name: 'Ghoonghat Bride (Blue)', species: 'human', palette: { skin: '#d89b72', top: '#1d3b72', bottom: '#172554', veil: '#3b66a8', trim: '#eab308', hair: '#0f172a' }, traits: ['clay_3d', 'veil_ghoonghat', 'pleated_ghagra', 'wide_horror_eyes', 'gold_cuffs'] },
    { id: 'ghoonghat_purple', category: '3d_horror', name: 'Ghoonghat Bride (Purple)', species: 'human', palette: { skin: '#d89b72', top: '#5b2166', bottom: '#3b0764', veil: '#9d5ca8', trim: '#eab308', hair: '#0f172a' }, traits: ['clay_3d', 'veil_ghoonghat', 'pleated_ghagra', 'wide_horror_eyes', 'gold_cuffs'] },
    { id: 'ghoonghat_maroon', category: '3d_horror', name: 'Ghoonghat Bride (Maroon)', species: 'human', palette: { skin: '#d4956a', top: '#7c2d23', bottom: '#45120d', veil: '#b4533c', trim: '#f59e0b', hair: '#0f172a' }, traits: ['clay_3d', 'veil_ghoonghat', 'pleated_ghagra', 'wide_horror_eyes', 'gold_cuffs'] },
    { id: 'ghoonghat_teal', category: '3d_horror', name: 'Ghoonghat Bride (Teal)', species: 'human', palette: { skin: '#d4956a', top: '#0e4f63', bottom: '#b91c1c', veil: '#155e75', trim: '#fbbf24', hair: '#0f172a' }, traits: ['clay_3d', 'veil_ghoonghat', 'pleated_ghagra', 'wide_horror_eyes', 'gold_cuffs'] },
    { id: 'clay_3d_hero', category: '3d_horror', name: '3D Clay Boy (Horror-Comedy)', species: 'human', palette: { skin: '#e09f67', top: '#0e7490', bottom: '#1e293b', hair: '#1c1917' }, traits: ['clay_3d', 'wide_horror_eyes'] },
    { id: 'clay_3d_kaka', category: '3d_horror', name: '3D Clay Kaka (Ochre)', species: 'human', palette: { skin: '#d49663', top: '#b4692e', bottom: '#3f2c1f', hair: '#27272a' }, traits: ['clay_3d', 'wide_horror_eyes', 'lantern'] },
    { id: 'horror_chudail_3d', category: '3d_horror', name: '3D Haunted Spirit', species: 'ghost', palette: { skin: '#cbd5e1', top: '#312e81', bottom: '#0f172a', veil: '#475569', trim: '#94a3b8', hair: '#020617' }, traits: ['clay_3d', 'veil_ghoonghat', 'wide_horror_eyes'] },
    { id: 'clay_3d_kid', category: '3d_horror', name: '3D Clay Kid', species: 'human', palette: { skin: '#e5a773', top: '#dc2626', bottom: '#1e3a8a', hair: '#1c1917' }, traits: ['clay_3d', 'wide_horror_eyes'] }
  ];

  const ROLE_OPTIONS = ['Auto-Assign', 'Lead Hero', 'Doctor', 'Boss', 'Villain', 'Detective', 'Supporting'];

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
    const traits = Array.isArray(ch.traits) ? ch.traits.map(t => String(t).toLowerCase()) : [];
    const skin = pal.skin || pal.belly || '#e5a773';
    const top = pal.fur || pal.top || '#2563eb';
    const bot = pal.bottom || '#1e293b';
    const hair = pal.hair || '#1a1412';

    // Clean stage backdrop
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#0f172a');
    bg.addColorStop(1, '#1e293b');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    // Uniform normalized full-body scaling inside virtual box (0..100 x 0..136)
    ctx.save();
    ctx.scale(W / 100, H / 136);
    const cx = 50, feetY = 128;
    const is3dClay = (state.styleTier === '3d_clay') || traits.includes('clay_3d') || traits.includes('veil_ghoonghat') || traits.includes('pleated_ghagra') || traits.includes('wide_horror_eyes');
    const isClassic = !is3dClay && (state.styleTier || '2d_classic') !== 'premium';

    if (is3dClay && (sp === 'human' || sp === 'ghost')) {
      // 3D Volumetric Clay & Veiled Ghoonghat Avatar Preview
      ctx.fillStyle = 'rgba(0, 0, 0, 0.48)';
      ctx.beginPath(); ctx.ellipse(cx, feetY, 22, 5, 0, 0, Math.PI * 2); ctx.fill();
      const trimCol = pal.trim || '#eab308';
      const veilCol = pal.veil || top;
      const isVeiled = traits.includes('veil_ghoonghat') || traits.includes('pleated_ghagra');

      if (isVeiled) {
        // Pleated bell-shaped ghagra skirt with vertical folds + gold/red scalloped border
        const skirtG = ctx.createLinearGradient(cx - 24, feetY - 68, cx + 24, feetY - 4);
        skirtG.addColorStop(0, top);
        skirtG.addColorStop(0.5, veilCol);
        skirtG.addColorStop(1, bot);
        ctx.fillStyle = skirtG;
        ctx.beginPath();
        ctx.moveTo(cx - 12, feetY - 64);
        ctx.quadraticCurveTo(cx - 20, feetY - 34, cx - 26, feetY - 6);
        ctx.lineTo(cx + 26, feetY - 6);
        ctx.quadraticCurveTo(cx + 20, feetY - 34, cx + 12, feetY - 64);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.32)'; ctx.lineWidth = 1.4;
        for (let f = -16; f <= 16; f += 6.4) {
          ctx.beginPath();
          ctx.moveTo(cx + f * 0.45, feetY - 62);
          ctx.lineTo(cx + f * 1.25, feetY - 8);
          ctx.stroke();
        }
        // Decorative bottom border
        ctx.fillStyle = bot; ctx.fillRect(cx - 26, feetY - 12, 52, 6);
        ctx.fillStyle = trimCol; ctx.fillRect(cx - 26, feetY - 14, 52, 2.5);
        // Draped torso + arms + gold wrist cuffs
        ctx.fillStyle = top;
        ctx.beginPath(); ctx.roundRect(cx - 15, feetY - 84, 30, 26, 9); ctx.fill();
        ctx.strokeStyle = top; ctx.lineWidth = 6.5; ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(cx - 14, feetY - 78); ctx.lineTo(cx - 22, feetY - 48);
        ctx.moveTo(cx + 14, feetY - 78); ctx.lineTo(cx + 22, feetY - 48);
        ctx.stroke();
        ctx.strokeStyle = trimCol; ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(cx - 23.5, feetY - 52); ctx.lineTo(cx - 18.5, feetY - 52);
        ctx.moveTo(cx + 18.5, feetY - 52); ctx.lineTo(cx + 23.5, feetY - 52);
        ctx.stroke();
        ctx.fillStyle = skin;
        ctx.beginPath(); ctx.arc(cx - 22, feetY - 45, 3.2, 0, Math.PI * 2); ctx.arc(cx + 22, feetY - 45, 3.2, 0, Math.PI * 2); ctx.fill();
        // Neck cowl & Ghoonghat head veil
        ctx.fillStyle = veilCol;
        ctx.beginPath();
        ctx.moveTo(cx - 14, feetY - 114);
        ctx.quadraticCurveTo(cx, feetY - 124, cx + 14, feetY - 114);
        ctx.lineTo(cx + 23, feetY - 68);
        ctx.lineTo(cx - 23, feetY - 68);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = trimCol;
        ctx.fillRect(cx - 22, feetY - 71, 44, 3);
      } else {
        // 3D Clay volumetric torso & trousers
        ctx.fillStyle = bot;
        ctx.fillRect(cx - 10, feetY - 34, 8, 30);
        ctx.fillRect(cx + 2, feetY - 34, 8, 30);
        const bodyG = ctx.createRadialGradient(cx - 5, feetY - 62, 3, cx, feetY - 54, 24);
        bodyG.addColorStop(0, top); bodyG.addColorStop(1, '#090d16');
        ctx.fillStyle = bodyG;
        ctx.beginPath(); ctx.roundRect(cx - 16, feetY - 76, 32, 44, 10); ctx.fill();
        ctx.strokeStyle = top; ctx.lineWidth = 6.2; ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(cx - 15, feetY - 68); ctx.lineTo(cx - 23, feetY - 44);
        ctx.moveTo(cx + 15, feetY - 68); ctx.lineTo(cx + 23, feetY - 44);
        ctx.stroke();
        ctx.fillStyle = skin;
        ctx.beginPath(); ctx.arc(cx - 23, feetY - 42, 3.4, 0, Math.PI * 2); ctx.arc(cx + 23, feetY - 42, 3.4, 0, Math.PI * 2); ctx.fill();
        ctx.fillRect(cx - 5, feetY - 84, 10, 10);
      }

      // 3D Sculpted Clay Head + wide haunted expressive eyes
      const hy = feetY - 98;
      const skinG = ctx.createRadialGradient(cx - 5, hy - 5, 3, cx, hy, 20);
      skinG.addColorStop(0, skin); skinG.addColorStop(0.75, skin); skinG.addColorStop(1, 'rgba(30,15,10,0.85)');
      ctx.fillStyle = skinG;
      ctx.beginPath(); ctx.ellipse(cx, hy, 15.5, 18.5, 0, 0, Math.PI * 2); ctx.fill();
      if (!isVeiled) {
        ctx.fillStyle = hair;
        ctx.beginPath(); ctx.ellipse(cx, hy - 15, 16, 7.5, 0, 0, Math.PI * 2); ctx.fill();
      }
      // Sculpted brows + wide horror-comedy eyes with iris & catchlights
      ctx.strokeStyle = '#14100c'; ctx.lineWidth = 2.0;
      ctx.beginPath(); ctx.moveTo(cx - 10, hy - 8); ctx.lineTo(cx - 3, hy - 9); ctx.moveTo(cx + 3, hy - 9); ctx.lineTo(cx + 10, hy - 8); ctx.stroke();
      ctx.fillStyle = '#f8fafc';
      ctx.beginPath(); ctx.ellipse(cx - 5.8, hy - 2.5, 4.6, 5.0, 0, 0, Math.PI * 2); ctx.ellipse(cx + 5.8, hy - 2.5, 4.6, 5.0, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#451a03';
      ctx.beginPath(); ctx.arc(cx - 5.8, hy - 2.2, 2.3, 0, Math.PI * 2); ctx.arc(cx + 5.8, hy - 2.2, 2.3, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#090d16';
      ctx.beginPath(); ctx.arc(cx - 5.8, hy - 2.2, 1.1, 0, Math.PI * 2); ctx.arc(cx + 5.8, hy - 2.2, 1.1, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(cx - 6.6, hy - 3.2, 0.7, 0, Math.PI * 2); ctx.arc(cx + 5.0, hy - 3.2, 0.7, 0, Math.PI * 2); ctx.fill();
      // Sculpted mouth with tiny upper teeth
      ctx.fillStyle = '#450a0a';
      ctx.beginPath(); ctx.ellipse(cx, hy + 10, 4.2, 3.2, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(cx - 2.8, hy + 7.4, 5.6, 1.5);
      ctx.restore();
      return;
    }

    // Ground shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.beginPath(); ctx.ellipse(cx, feetY, 18, 4, 0, 0, Math.PI * 2); ctx.fill();

    ctx.strokeStyle = isClassic ? '#14100c' : '#090d16';
    ctx.lineWidth = isClassic ? 2.4 : 2.0;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (isClassic && sp !== 'bird' && sp !== 'ghost' && sp !== 'robot') {
      // STRICT 2D CLASSIC STYLE: Pill-capsule torso, split two-tone shade, thin stick limbs & oval shoes
      if (sp === 'monkey' || sp === 'dog' || sp === 'cat' || sp === 'lion' || sp === 'cow') {
        ctx.strokeStyle = sp === 'cow' ? '#1e293b' : top;
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.moveTo(cx - 12, feetY - 34);
        ctx.quadraticCurveTo(cx - 34, feetY - 46, cx - 24, feetY - 76);
        ctx.stroke();
      }
      // Thin stick legs + oval shoes
      ctx.strokeStyle = '#14100c';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(cx - 6, feetY - 30); ctx.lineTo(cx - 6, feetY - 3);
      ctx.moveTo(cx + 6, feetY - 30); ctx.lineTo(cx + 6, feetY - 3);
      ctx.stroke();
      ctx.fillStyle = '#111827';
      ctx.beginPath();
      ctx.ellipse(cx - 8, feetY - 2, 5.5, 2.8, 0, 0, Math.PI * 2);
      ctx.ellipse(cx + 8, feetY - 2, 5.5, 2.8, 0, 0, Math.PI * 2);
      ctx.fill();

      // Thin stick arms
      ctx.beginPath();
      ctx.moveTo(cx - 14, feetY - 64); ctx.lineTo(cx - 24, feetY - 43);
      ctx.moveTo(cx + 14, feetY - 64); ctx.lineTo(cx + 24, feetY - 43);
      ctx.stroke();

      // Capsule pill torso + dark hem + crisp collar/tie or tan belly
      ctx.fillStyle = top;
      ctx.lineWidth = 2.3;
      ctx.beginPath();
      ctx.roundRect(cx - 14.5, feetY - 72, 29, 43, 13);
      ctx.fill();
      ctx.save();
      ctx.clip();
      ctx.fillStyle = 'rgba(0,0,0,0.14)';
      ctx.fillRect(cx + 2, feetY - 72, 16, 44);
      ctx.fillStyle = bot;
      ctx.fillRect(cx - 15, feetY - 37, 30, 10);
      if (sp !== 'human') {
        ctx.fillStyle = skin;
        ctx.beginPath(); ctx.ellipse(cx, feetY - 52, 8.5, 13, 0, 0, Math.PI * 2); ctx.fill();
      } else if (traits.includes('saree') || traits.includes('dupatta')) {
        ctx.fillStyle = '#facc15';
        ctx.beginPath(); ctx.moveTo(cx - 14, feetY - 70); ctx.lineTo(cx + 14, feetY - 38); ctx.lineTo(cx + 8, feetY - 34); ctx.lineTo(cx - 14, feetY - 62); ctx.closePath(); ctx.fill();
      } else {
        ctx.fillStyle = '#ffffff';
        ctx.beginPath(); ctx.moveTo(cx - 6, feetY - 72); ctx.lineTo(cx, feetY - 64); ctx.lineTo(cx + 6, feetY - 72); ctx.closePath(); ctx.fill();
        if (traits.includes('tie') || traits.includes('suit_tie') || traits.includes('doctor_coat')) {
          ctx.fillStyle = '#dc2626';
          ctx.beginPath(); ctx.moveTo(cx - 2.6, feetY - 65); ctx.lineTo(cx + 2.6, feetY - 65); ctx.lineTo(cx, feetY - 45); ctx.closePath(); ctx.fill();
        }
      }
      ctx.restore();
      ctx.strokeStyle = '#14100c';
      ctx.beginPath(); ctx.roundRect(cx - 14.5, feetY - 72, 29, 43, 13); ctx.stroke();

      // Big round classic cartoon head + right split shade
      const hy = feetY - 94;
      if (sp !== 'human') {
        ctx.fillStyle = top;
        ctx.beginPath(); ctx.arc(cx - 17, hy - 2, 5.5, 0, Math.PI * 2); ctx.arc(cx + 17, hy - 2, 5.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      ctx.fillStyle = sp === 'human' ? skin : top;
      ctx.beginPath(); ctx.arc(cx, hy, 18, 0, Math.PI * 2); ctx.fill();
      ctx.save();
      ctx.clip();
      ctx.fillStyle = 'rgba(0,0,0,0.10)';
      ctx.fillRect(cx + 5, hy - 20, 16, 40);
      if (sp === 'human') {
        ctx.fillStyle = hair;
        ctx.beginPath(); ctx.ellipse(cx, hy - 14, 18, 7, 0, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.fillStyle = skin;
        ctx.beginPath(); ctx.ellipse(cx, hy + 5, 11.5, 8, 0, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
      ctx.beginPath(); ctx.arc(cx, hy, 18, 0, Math.PI * 2); ctx.stroke();

      if (traits.includes('turban')) {
        ctx.fillStyle = hair === '#1a1412' ? '#f59e0b' : hair;
        ctx.beginPath(); ctx.ellipse(cx, hy - 16, 18, 8, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      } else if (traits.includes('hat') || traits.includes('cap') || traits.includes('police_cap') || traits.includes('hard_hat')) {
        ctx.fillStyle = traits.includes('hard_hat') ? '#facc15' : '#475569';
        ctx.beginPath(); ctx.arc(cx, hy - 12, 17, Math.PI, 0); ctx.closePath(); ctx.fill(); ctx.stroke();
      }

      // Expressive classic eyes + thin wire glasses + clean moustache above lip
      ctx.fillStyle = '#ffffff'; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(cx - 5.8, hy - 1.5, 3.8, 0, Math.PI * 2); ctx.arc(cx + 5.8, hy - 1.5, 3.8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#14100c';
      ctx.beginPath(); ctx.arc(cx - 5.8, hy - 1.5, 1.8, 0, Math.PI * 2); ctx.arc(cx + 5.8, hy - 1.5, 1.8, 0, Math.PI * 2); ctx.fill();
      if (traits.includes('glasses')) {
        ctx.strokeStyle = '#334155'; ctx.lineWidth = 1.3;
        ctx.beginPath(); ctx.arc(cx - 5.8, hy - 1.5, 5.2, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(cx + 5.8, hy - 1.5, 5.2, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx - 0.6, hy - 1.5); ctx.lineTo(cx + 0.6, hy - 1.5); ctx.stroke();
      }
      if (traits.includes('moustache')) {
        ctx.fillStyle = '#14100c';
        ctx.beginPath(); ctx.ellipse(cx - 3.8, hy + 5, 4.4, 1.8, -0.15, 0, Math.PI * 2); ctx.ellipse(cx + 3.8, hy + 5, 4.4, 1.8, 0.15, 0, Math.PI * 2); ctx.fill();
      }
      ctx.strokeStyle = '#14100c'; ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.arc(cx, hy + 9, 4.2, 0.15 * Math.PI, 0.85 * Math.PI); ctx.stroke();
      ctx.restore();
      return;
    }

    if (sp === 'bird') {
      ctx.fillStyle = top;
      ctx.beginPath(); ctx.ellipse(cx, feetY - 40, 22, 16, -0.1, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.arc(cx + 12, feetY - 58, 12, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(cx + 15, feetY - 60, 3.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#090d16'; ctx.beginPath(); ctx.arc(cx + 16, feetY - 60, 1.4, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#facc15';
      ctx.beginPath(); ctx.moveTo(cx + 22, feetY - 61); ctx.lineTo(cx + 33, feetY - 57); ctx.lineTo(cx + 22, feetY - 53); ctx.closePath(); ctx.fill(); ctx.stroke();
      // Bird legs
      ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 2.2;
      ctx.beginPath(); ctx.moveTo(cx - 5, feetY - 24); ctx.lineTo(cx - 5, feetY - 2); ctx.moveTo(cx + 5, feetY - 24); ctx.lineTo(cx + 5, feetY - 2); ctx.stroke();
      ctx.restore();
      return;
    }

    if (sp === 'ghost') {
      ctx.fillStyle = top === '#2563eb' ? '#e2e8f0' : top;
      ctx.beginPath();
      ctx.arc(cx, feetY - 72, 22, Math.PI, 0);
      ctx.lineTo(cx + 22, feetY - 12);
      ctx.lineTo(cx + 11, feetY - 20);
      ctx.lineTo(cx, feetY - 12);
      ctx.lineTo(cx - 11, feetY - 20);
      ctx.lineTo(cx - 22, feetY - 12);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      // Ghost arms & happy face
      ctx.fillStyle = '#090d16';
      ctx.beginPath(); ctx.arc(cx - 7, feetY - 72, 3.4, 0, Math.PI * 2); ctx.arc(cx + 7, feetY - 72, 3.4, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(cx, feetY - 62, 5, 0.1 * Math.PI, 0.9 * Math.PI); ctx.stroke();
      ctx.restore();
      return;
    }

    if (sp === 'robot') {
      // Legs & boots
      ctx.fillStyle = bot; ctx.fillRect(cx - 11, feetY - 30, 8, 25); ctx.strokeRect(cx - 11, feetY - 30, 8, 25);
      ctx.fillRect(cx + 3, feetY - 30, 8, 25); ctx.strokeRect(cx + 3, feetY - 30, 8, 25);
      ctx.fillStyle = '#0f172a'; ctx.fillRect(cx - 13, feetY - 7, 11, 6); ctx.fillRect(cx + 2, feetY - 7, 11, 6);
      // Metal torso + glowing chest core
      ctx.fillStyle = top;
      ctx.beginPath(); ctx.roundRect(cx - 17, feetY - 74, 34, 44, 6); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#38bdf8'; ctx.fillRect(cx - 8, feetY - 64, 16, 12); ctx.strokeRect(cx - 8, feetY - 64, 16, 12);
      // Both arms & clamp hands
      ctx.strokeStyle = '#64748b'; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.moveTo(cx - 17, feetY - 66); ctx.lineTo(cx - 26, feetY - 40); ctx.moveTo(cx + 17, feetY - 66); ctx.lineTo(cx + 26, feetY - 40); ctx.stroke();
      // Neck + Antenna + Visor Head
      ctx.fillStyle = '#94a3b8'; ctx.fillRect(cx - 4, feetY - 82, 8, 9);
      ctx.strokeStyle = '#090d16'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(cx, feetY - 114); ctx.lineTo(cx, feetY - 124); ctx.stroke();
      ctx.fillStyle = '#facc15'; ctx.beginPath(); ctx.arc(cx, feetY - 125, 3.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = top; ctx.beginPath(); ctx.roundRect(cx - 18, feetY - 114, 36, 32, 8); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#0f172a'; ctx.beginPath(); ctx.roundRect(cx - 13, feetY - 107, 26, 14, 4); ctx.fill();
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath(); ctx.arc(cx - 6, feetY - 100, 3, 0, Math.PI * 2); ctx.arc(cx + 6, feetY - 100, 3, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#4ade80'; ctx.beginPath(); ctx.moveTo(cx - 6, feetY - 88); ctx.lineTo(cx + 6, feetY - 88); ctx.stroke();
      ctx.restore();
      return;
    }

    // Species tail for animals
    if (sp === 'monkey' || sp === 'dog' || sp === 'cat' || sp === 'lion' || sp === 'cow') {
      ctx.strokeStyle = sp === 'cow' ? '#1e293b' : top;
      ctx.lineWidth = sp === 'monkey' ? 4.2 : 3.5;
      ctx.beginPath();
      ctx.moveTo(cx - 14, feetY - 36);
      if (sp === 'monkey') ctx.bezierCurveTo(cx - 38, feetY - 40, cx - 38, feetY - 76, cx - 23, feetY - 82);
      else ctx.quadraticCurveTo(cx - 34, feetY - 46, cx - 28, feetY - 62);
      ctx.stroke();
      ctx.strokeStyle = '#090d16'; ctx.lineWidth = 2.0;
    }

    // Legs & Shoes (full bottom anchor!)
    ctx.fillStyle = sp === 'human' ? bot : top;
    ctx.fillRect(cx - 10, feetY - 34, 7.5, 29); ctx.strokeRect(cx - 10, feetY - 34, 7.5, 29);
    ctx.fillRect(cx + 2.5, feetY - 34, 7.5, 29); ctx.strokeRect(cx + 2.5, feetY - 34, 7.5, 29);
    ctx.fillStyle = sp === 'human' ? '#0f172a' : hair;
    ctx.beginPath();
    ctx.ellipse(cx - 7, feetY - 3, 6, 3.2, 0, 0, Math.PI * 2);
    ctx.ellipse(cx + 7, feetY - 3, 6, 3.2, 0, 0, Math.PI * 2);
    ctx.fill();

    // Optional back long hair
    if (sp === 'human' && (traits.includes('long_hair') || traits.includes('longhair'))) {
      ctx.fillStyle = hair;
      ctx.beginPath(); ctx.roundRect(cx - 21, feetY - 109, 42, 42, 11); ctx.fill(); ctx.stroke();
    }

    // Neck connecting torso to head cleanly
    ctx.fillStyle = sp === 'human' ? skin : top;
    ctx.fillRect(cx - 4.5, feetY - 82, 9, 12);
    ctx.strokeRect(cx - 4.5, feetY - 82, 9, 12);

    // Torso / Outfit
    ctx.fillStyle = top;
    ctx.beginPath(); ctx.roundRect(cx - 16, feetY - 74, 32, 43, 11); ctx.fill(); ctx.stroke();

    if (sp !== 'human') {
      ctx.fillStyle = skin;
      ctx.beginPath(); ctx.ellipse(cx, feetY - 52, 9, 14, 0, 0, Math.PI * 2); ctx.fill();
      if (sp === 'cow') {
        ctx.fillStyle = '#1e293b';
        ctx.beginPath(); ctx.arc(cx - 9, feetY - 62, 5, 0, Math.PI * 2); ctx.arc(cx + 10, feetY - 46, 4.5, 0, Math.PI * 2); ctx.fill();
      }
    } else {
      if (traits.includes('doctor_coat')) {
        ctx.fillStyle = '#f8fafc';
        ctx.beginPath(); ctx.roundRect(cx - 16, feetY - 74, 32, 46, 8); ctx.fill(); ctx.stroke();
        ctx.strokeStyle = '#94a3b8'; ctx.beginPath(); ctx.moveTo(cx, feetY - 72); ctx.lineTo(cx, feetY - 30); ctx.stroke();
      }
      if (traits.includes('lawyer_robe')) {
        ctx.fillStyle = '#0f172a';
        ctx.beginPath(); ctx.roundRect(cx - 16, feetY - 74, 32, 46, 8); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.fillRect(cx - 5, feetY - 73, 4, 12); ctx.fillRect(cx + 1, feetY - 73, 4, 12);
      }
      if (traits.includes('safety_vest')) {
        ctx.fillStyle = '#facc15';
        ctx.fillRect(cx - 14, feetY - 71, 28, 34);
        ctx.fillStyle = '#e2e8f0'; ctx.fillRect(cx - 14, feetY - 49, 28, 5);
      }
      if (traits.includes('apron')) {
        ctx.fillStyle = '#f8fafc'; ctx.fillRect(cx - 11, feetY - 60, 22, 27); ctx.strokeRect(cx - 11, feetY - 60, 22, 27);
      }
      if (traits.includes('saree') || traits.includes('dupatta')) {
        ctx.fillStyle = bot === '#1e293b' ? '#facc15' : bot;
        ctx.beginPath(); ctx.moveTo(cx - 15, feetY - 70); ctx.lineTo(cx + 16, feetY - 38); ctx.lineTo(cx + 10, feetY - 32); ctx.lineTo(cx - 16, feetY - 62); ctx.closePath(); ctx.fill();
      }
      if (traits.includes('tie') || traits.includes('suit_tie')) {
        ctx.fillStyle = '#f8fafc';
        ctx.beginPath(); ctx.moveTo(cx - 6, feetY - 73); ctx.lineTo(cx, feetY - 65); ctx.lineTo(cx + 6, feetY - 73); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#dc2626';
        ctx.beginPath(); ctx.moveTo(cx - 3, feetY - 66); ctx.lineTo(cx + 3, feetY - 66); ctx.lineTo(cx, feetY - 44); ctx.closePath(); ctx.fill();
      }
      if (traits.includes('stethoscope')) {
        ctx.strokeStyle = '#334155'; ctx.lineWidth = 2.2;
        ctx.beginPath(); ctx.arc(cx, feetY - 66, 9, 0.1 * Math.PI, 0.9 * Math.PI); ctx.stroke();
        ctx.fillStyle = '#94a3b8'; ctx.beginPath(); ctx.arc(cx + 8, feetY - 56, 3.2, 0, Math.PI * 2); ctx.fill();
      }
    }

    // Both Articulated Sleeves & Hands cleanly joined to shoulders (Premium Full-Body Illustrated)
    ctx.strokeStyle = sp === 'human' ? (traits.includes('doctor_coat') ? '#f8fafc' : top) : top;
    ctx.lineWidth = 6.2;
    ctx.beginPath();
    ctx.moveTo(cx - 15, feetY - 66); ctx.lineTo(cx - 21, feetY - 54); ctx.lineTo(cx - 24, feetY - 44);
    ctx.moveTo(cx + 15, feetY - 66); ctx.lineTo(cx + 21, feetY - 54); ctx.lineTo(cx + 24, feetY - 44);
    ctx.stroke();
    ctx.strokeStyle = '#090d16'; ctx.lineWidth = 1.7;
    ctx.beginPath();
    ctx.moveTo(cx - 15, feetY - 69); ctx.lineTo(cx - 25, feetY - 45);
    ctx.moveTo(cx + 15, feetY - 69); ctx.lineTo(cx + 25, feetY - 45);
    ctx.stroke();
    ctx.fillStyle = sp === 'human' ? skin : top; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.arc(cx - 24, feetY - 43, 3.6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.beginPath(); ctx.arc(cx + 24, feetY - 43, 3.6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

    // Hand props
    if (traits.includes('mic')) {
      ctx.fillStyle = '#1e293b'; ctx.fillRect(cx + 22, feetY - 54, 4, 12);
      ctx.fillStyle = '#94a3b8'; ctx.beginPath(); ctx.arc(cx + 24, feetY - 56, 4.5, 0, Math.PI * 2); ctx.fill();
    } else if (traits.includes('book')) {
      ctx.fillStyle = '#2563eb'; ctx.fillRect(cx - 30, feetY - 54, 11, 14); ctx.strokeRect(cx - 30, feetY - 54, 11, 14);
    } else if (traits.includes('walking_stick')) {
      ctx.strokeStyle = '#78350f'; ctx.lineWidth = 2.8;
      ctx.beginPath(); ctx.moveTo(cx + 24, feetY - 45); ctx.lineTo(cx + 27, feetY); ctx.stroke();
    } else if (traits.includes('delivery_bag')) {
      ctx.fillStyle = '#facc15'; ctx.fillRect(cx + 19, feetY - 48, 12, 14); ctx.strokeRect(cx + 19, feetY - 48, 12, 14);
    }

    // Head & Clear Visible Face
    const hy = feetY - 96;
    ctx.strokeStyle = '#090d16'; ctx.lineWidth = 2.0;
    if (sp === 'lion') {
      ctx.fillStyle = '#78350f';
      ctx.beginPath(); ctx.arc(cx, hy, 23, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    if (sp === 'monkey' || sp === 'lion' || sp === 'dog' || sp === 'cow') {
      ctx.fillStyle = top;
      ctx.beginPath(); ctx.arc(cx - 17, hy - 2, 5.5, 0, Math.PI * 2); ctx.arc(cx + 17, hy - 2, 5.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    } else if (sp === 'cat') {
      ctx.fillStyle = top;
      ctx.beginPath(); ctx.moveTo(cx - 15, hy - 8); ctx.lineTo(cx - 14, hy - 24); ctx.lineTo(cx - 3, hy - 14); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cx + 15, hy - 8); ctx.lineTo(cx + 14, hy - 24); ctx.lineTo(cx + 3, hy - 14); ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    if (sp === 'human' && traits.includes('bun')) {
      ctx.fillStyle = hair; ctx.beginPath(); ctx.arc(cx - 16, hy - 6, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }

    ctx.fillStyle = sp === 'human' ? skin : top;
    ctx.beginPath(); ctx.arc(cx, hy, 17, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

    if (sp === 'human') {
      ctx.fillStyle = hair;
      ctx.beginPath(); ctx.ellipse(cx, hy - 12.5, 17, 7.5, 0, 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.fillStyle = skin;
      ctx.beginPath(); ctx.ellipse(cx, hy + 5, 11, 7.5, 0, 0, Math.PI * 2); ctx.fill();
    }

    // Headwear strictly above brow line
    if (traits.includes('turban')) {
      ctx.fillStyle = hair === '#1a1412' ? '#f59e0b' : hair;
      ctx.beginPath(); ctx.ellipse(cx, hy - 16, 19, 9.5, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    } else if (traits.includes('chef_hat')) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(cx - 13, hy - 24, 26, 10); ctx.strokeRect(cx - 13, hy - 24, 26, 10);
      ctx.beginPath(); ctx.arc(cx - 7, hy - 26, 8, 0, Math.PI * 2); ctx.arc(cx + 7, hy - 26, 8, 0, Math.PI * 2); ctx.arc(cx, hy - 29, 9, 0, Math.PI * 2); ctx.fill();
    } else if (traits.includes('hard_hat')) {
      ctx.fillStyle = '#facc15';
      ctx.beginPath(); ctx.arc(cx, hy - 12, 18, Math.PI, 0); ctx.closePath(); ctx.fill(); ctx.stroke();
    } else if (traits.includes('police_cap')) {
      ctx.fillStyle = '#78350f';
      ctx.beginPath(); ctx.roundRect(cx - 17, hy - 25, 34, 12, 4); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#0f172a'; ctx.fillRect(cx - 18, hy - 15, 36, 4);
    } else if (traits.includes('nurse_cap')) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(cx - 11, hy - 25, 22, 10); ctx.strokeRect(cx - 11, hy - 25, 22, 10);
      ctx.fillStyle = '#ef4444'; ctx.fillRect(cx - 1.5, hy - 23, 3, 7); ctx.fillRect(cx - 3.5, hy - 21, 7, 3);
    } else if (traits.includes('hat') || traits.includes('cap')) {
      ctx.fillStyle = '#78350f';
      ctx.fillRect(cx - 19, hy - 15, 38, 4); ctx.fillRect(cx - 12, hy - 26, 24, 11);
    } else if (traits.includes('headband')) {
      ctx.fillStyle = '#ef4444'; ctx.fillRect(cx - 16, hy - 13, 32, 4);
    }
    if (traits.includes('headphones')) {
      ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 2.6;
      ctx.beginPath(); ctx.arc(cx, hy - 2, 19, Math.PI * 1.05, Math.PI * 1.95); ctx.stroke();
      ctx.fillStyle = '#1e293b'; ctx.fillRect(cx - 21, hy - 6, 5, 11); ctx.fillRect(cx + 16, hy - 6, 5, 11);
    }

    // Eyebrows + Eyes + Glasses + Moustache + Beard + Smile
    ctx.strokeStyle = hair; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(cx - 9, hy - 7); ctx.lineTo(cx - 3, hy - 7); ctx.moveTo(cx + 3, hy - 7); ctx.lineTo(cx + 9, hy - 7); ctx.stroke();
    if (traits.includes('sunglasses')) {
      ctx.fillStyle = '#090d16'; ctx.strokeStyle = '#cbd5e1'; ctx.lineWidth = 1.4;
      ctx.fillRect(cx - 12, hy - 5, 10, 6); ctx.strokeRect(cx - 12, hy - 5, 10, 6);
      ctx.fillRect(cx + 2, hy - 5, 10, 6); ctx.strokeRect(cx + 2, hy - 5, 10, 6);
    } else {
      ctx.fillStyle = '#fff'; ctx.strokeStyle = '#090d16'; ctx.lineWidth = 1.3;
      ctx.beginPath(); ctx.arc(cx - 5.5, hy - 2, 3.6, 0, Math.PI * 2); ctx.arc(cx + 5.5, hy - 2, 3.6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#090d16';
      ctx.beginPath(); ctx.arc(cx - 5.5, hy - 2, 1.7, 0, Math.PI * 2); ctx.arc(cx + 5.5, hy - 2, 1.7, 0, Math.PI * 2); ctx.fill();
      if (traits.includes('glasses')) {
        ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 1.3;
        ctx.beginPath(); ctx.arc(cx - 5.5, hy - 2, 5, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(cx + 5.5, hy - 2, 5, 0, Math.PI * 2); ctx.stroke();
      }
    }
    if (traits.includes('beard')) {
      ctx.fillStyle = hair;
      ctx.beginPath(); ctx.moveTo(cx - 11, hy + 6); ctx.quadraticCurveTo(cx, hy + 22, cx + 11, hy + 6); ctx.closePath(); ctx.fill();
    }
    if (traits.includes('moustache')) {
      ctx.fillStyle = '#18181b';
      ctx.beginPath(); ctx.ellipse(cx - 4, hy + 4.2, 4.8, 2, -0.15, 0, Math.PI * 2); ctx.ellipse(cx + 4, hy + 4.2, 4.8, 2, 0.15, 0, Math.PI * 2); ctx.fill();
    }
    ctx.strokeStyle = '#090d16'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.arc(cx, hy + 8.5, 4.4, 0.15 * Math.PI, 0.85 * Math.PI); ctx.stroke();
    ctx.restore();
  }

  function updateDetectedVideoCharacters(storyMeta) {
    const charsObj = (storyMeta && storyMeta.characters) || {};
    state.videoCharacters = Object.values(charsObj).map(c => ({
      id: c.id,
      category: 'people',
      name: c.name || c.id,
      species: c.species || 'human',
      palette: c.palette || {},
      traits: Array.isArray(c.traits) ? c.traits : []
    }));
  }

  const PINNED_CHARS_KEY = 'zuppo_pinned_chars_v1';

  function loadPinnedCharacters() {
    try { localStorage.removeItem(PINNED_CHARS_KEY); } catch {}
    state.selectedCharacters = [];
    state.charAutoMatch = true;
  }

  function savePinnedCharacters() {
    try { localStorage.removeItem(PINNED_CHARS_KEY); } catch {}
  }

  function renderSelectedCharacterChips() {
    savePinnedCharacters();
    if ($('charAutoMatchChk')) {
      $('charAutoMatchChk').checked = Boolean(state.charAutoMatch && !state.selectedCharacters.length);
    }
    if ($('charSelectionSummary')) {
      $('charSelectionSummary').textContent = state.selectedCharacters.length
        ? `${state.selectedCharacters.length} character(s) pinned silently across scenes`
        : 'Auto-Match from Story (0 pinned)';
    }
  }

  function toggleCharacterSelection(charObj) {
    const idx = state.selectedCharacters.findIndex(x => x.id === charObj.id);
    if (idx >= 0) {
      state.selectedCharacters.splice(idx, 1);
      if (!state.selectedCharacters.length) state.charAutoMatch = true;
    } else {
      state.charAutoMatch = false;
      state.selectedCharacters.push({
        id: charObj.id,
        name: charObj.name,
        category: charObj.category || 'people',
        species: charObj.species || 'human',
        palette: { ...(charObj.palette || {}) },
        traits: [...(charObj.traits || [])],
        role: 'Auto-Assign'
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
    cv.width = 86; cv.height = 116;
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
      const dup = document.createElement('button');
      dup.type = 'button'; dup.className = 'char-mini-act'; dup.textContent = 'Copy';
      dup.onclick = ev => {
        ev.stopPropagation();
        const copy = JSON.parse(JSON.stringify(ch));
        copy.id = 'cust_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
        copy.name = `${ch.name} Copy`;
        state.customCharacters.push(copy);
        saveCustomCharacters();
        renderCharacterModalGrids();
      };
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
      acts.append(ed, dup, del);
      card.appendChild(acts);
    }
    return card;
  }

  function renderCharacterModalGrids() {
    const cat = state.activeCharCategory || 'all';
    const vWrap = $('charVideoDetectedWrap');
    const vGrid = $('charVideoGrid');
    if (vWrap && vGrid) {
      vGrid.innerHTML = '';
      if (state.videoCharacters.length && cat === 'all') {
        vWrap.classList.remove('hidden');
        state.videoCharacters.forEach(ch => vGrid.appendChild(makeCharCardElement(ch, false)));
      } else {
        vWrap.classList.add('hidden');
      }
    }
    if ($('charBuiltinGrid')) {
      $('charBuiltinGrid').innerHTML = '';
      const filtered = BUILTIN_CHARACTER_PRESETS.filter(ch => cat === 'all' || ch.category === cat);
      filtered.forEach(ch => $('charBuiltinGrid').appendChild(makeCharCardElement(ch, false)));
      if (cat === 'all' && state.customCharacters.length) {
        state.customCharacters.forEach(ch => $('charBuiltinGrid').appendChild(makeCharCardElement(ch, true)));
      }
    }
    if ($('charCustomGrid')) {
      const cg = $('charCustomGrid');
      cg.innerHTML = '';
      if (!state.customCharacters.length) {
        cg.innerHTML = '<div style="grid-column:1/-1; color:#94a3b8; font-size:11.5px; padding:10px 0;">No custom characters yet — click "+ Create Character" above to build your own reusable character!</div>';
      } else {
        state.customCharacters.forEach(ch => cg.appendChild(makeCharCardElement(ch, true)));
      }
    }
    renderSelectedCharacterChips();
  }

  function readBuilderCharacter() {
    const name = ($('cbNameInput')?.value || '').trim() || 'Custom Character';
    const category = $('cbCategorySel')?.value || 'people';
    const species = $('cbSpeciesSel')?.value || 'human';
    const skin = $('cbSkinColor')?.value || '#e5a773';
    const top = $('cbTopColor')?.value || '#2563eb';
    const bottom = $('cbBottomColor')?.value || '#1e293b';
    const hair = $('cbHairColor')?.value || '#1a1412';
    const traits = Array.from(document.querySelectorAll('#cbTraitsWrap input:checked')).map(i => i.value);
    return {
      id: state.editingCustomCharId || ('cust_' + name.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 18) + '_' + Date.now().toString(36).slice(-3)),
      name,
      category,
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
    if ($('cbCategorySel')) $('cbCategorySel').value = existing ? (existing.category || 'people') : 'people';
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
      state.charAutoMatch = true;
      renderSelectedCharacterChips();
      renderCharacterModalGrids();
    };
  }
  if ($('charAutoMatchChk')) {
    $('charAutoMatchChk').onchange = () => {
      if ($('charAutoMatchChk').checked) {
        state.charAutoMatch = true;
        state.selectedCharacters = [];
      } else {
        state.charAutoMatch = false;
      }
      renderSelectedCharacterChips();
      renderCharacterModalGrids();
    };
  }
  document.querySelectorAll('#charCategoryTabs .char-tab-btn').forEach(btn => {
    btn.onclick = () => {
      const c = btn.dataset.charcat || 'all';
      state.activeCharCategory = c;
      document.querySelectorAll('#charCategoryTabs .char-tab-btn').forEach(b => b.classList.toggle('active', b === btn));
      $('charPaneCatalog')?.classList.toggle('hidden', c === 'custom');
      $('charPaneCustom')?.classList.toggle('hidden', c !== 'custom');
      renderCharacterModalGrids();
    };
  });
  if ($('openNewCustomCharBtn')) $('openNewCustomCharBtn').onclick = () => openCustomCharBuilder(null);
  if ($('cancelCharBuilderBtn')) $('cancelCharBuilderBtn').onclick = () => $('charBuilderCard')?.classList.add('hidden');
  ['cbNameInput', 'cbCategorySel', 'cbSpeciesSel', 'cbSkinColor', 'cbTopColor', 'cbBottomColor', 'cbHairColor'].forEach(id => {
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
      else {
        state.charAutoMatch = false;
        state.selectedCharacters.push({ ...built, role: 'Auto-Assign' });
      }
      saveCustomCharacters();
      $('charBuilderCard')?.classList.add('hidden');
      renderSelectedCharacterChips();
      renderCharacterModalGrids();
    };
  }
  loadCustomCharacters();
  loadPinnedCharacters();
  syncStyleTierUI();
  renderSelectedCharacterChips();
  updateDetectedIntentUI();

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

  function setGeneratingButtonState(active) {
    state.isGenerating = Boolean(active);
    const btn = $('generateVideoBtn');
    if (btn) {
      btn.disabled = false;
      btn.classList.toggle('is-stop', active);
      btn.innerHTML = active
        ? '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"/></svg>'
        : '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>';
      btn.title = active ? 'Stop generation' : 'Generate & Run Video (Ctrl+Enter)';
      btn.setAttribute('aria-label', active ? 'Stop generation' : 'Generate Video');
    }
    const stopPill = $('centerStopGenBtn');
    if (stopPill) stopPill.classList.toggle('hidden', !active);
  }

  function startCircularProgressLoader(subText = 'Planning scenes...', startPct = 2) {
    if (progTimerId) { clearInterval(progTimerId); progTimerId = null; }
    $('promptStatusLog')?.classList.add('hidden');
    const ov = $('genProgressOverlay');
    if (ov) {
      ov.classList.remove('hidden', 'fading-out');
    }
    if ($('genProgressTitle')) $('genProgressTitle').textContent = 'Generating...';
    progCurrent = Math.max(2, Number(startPct) || 2);
    progTarget = Math.max(progCurrent + 6, 12);
    _paintCircularRing(progCurrent, subText);
    setGeneratingButtonState(true);
    progTimerId = setInterval(() => {
      if (progCurrent < progTarget) {
        progCurrent = Math.min(progTarget, progCurrent + Math.max(0.35, (progTarget - progCurrent) * 0.16));
      } else if (progCurrent < Math.min(92, progTarget + 4)) {
        progCurrent = Math.min(Math.min(92, progTarget + 4), progCurrent + 0.06);
      }
      _paintCircularRing(progCurrent, null);
    }, 90);
  }

  function advanceCircularProgress(pct, subText) {
    progTarget = Math.max(progTarget, Math.min(98, Number(pct) || 0));
    if (progCurrent < progTarget) progCurrent = Math.max(progCurrent, progTarget - 3);
    _paintCircularRing(progCurrent, subText);
  }

  async function finishCircularProgressLoader(ok) {
    if (progTimerId) { clearInterval(progTimerId); progTimerId = null; }
    setGeneratingButtonState(false);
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

  async function cancelActiveGeneration() {
    if (!state.isGenerating) return;
    const stopJobId = state.currentJobId;
    if (stopJobId) state.cancelledJobIds.add(stopJobId);
    state.currentJobId = '';
    if (state.abortController) {
      try { state.abortController.abort(); } catch {}
      state.abortController = null;
    }
    await finishCircularProgressLoader(false);
    if (!state.hasActiveVideo && $('emptyPreviewState')) {
      $('emptyPreviewState').classList.remove('hidden');
    }
    if (state.hasActiveVideo) {
      setPreviewToolbarEnabled(true);
    }
    setStatusLog($('promptStatusLog'), 'Generation stopped.', 'warn', 3500);
    if (stopJobId) {
      fetch(`/api/jobs/${encodeURIComponent(stopJobId)}/cancel`, { method: 'POST' }).catch(() => {});
    }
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
      return Math.max(5, Math.min(600, Math.round(parseFloat(minMatch[1]) * 60 * 10) / 10));
    }
    const secMatch = txt.match(/^(\d+(?:\.\d+)?)\s*(s|sec|secs|second|seconds)?$/);
    if (secMatch) {
      return Math.max(5, Math.min(600, Math.round(parseFloat(secMatch[1]) * 10) / 10));
    }
    return null;
  }

  async function runGeneration(resumeRunId = null, resumePct = 80) {
    if (state.isGenerating) return;
    if (pendingUploadPromises.size > 0) {
      setStatusLog($('promptStatusLog'), 'Finishing media upload before generating...', '', 2500);
      await waitForPendingMediaUploads();
    }
    const rawUnifiedText = ($('storyPromptInput')?.value || '').trim();
    const effMode = detectGenerationIntent();
    state.mode = effMode;
    state.lastCheckpointRunId = '';

    let unifiedText = rawUnifiedText;
    let autoAppliedCmds = [];
    if (window.SlashCommandEngine && rawUnifiedText) {
      const Eng = window.SlashCommandEngine;
      const aspect = $('storyAspectSelect')?.value || '9:16';
      const durHint = parseFloat($('storyDurationInput')?.value || '') || 0;
      const style = state.styleTier || '2d_classic';
      const existingCmds = Eng.extractSlashCommands(rawUnifiedText);
      const lowSet = new Set(existingCmds.map(c => c.toLowerCase()));
      const additions = [];
      let augmentedRaw = rawUnifiedText;

      if (effMode !== 'edit') {
        const rec = Eng.analyzeOfflineRecommendations({
          text: rawUnifiedText,
          style,
          aspectRatio: aspect,
          duration: durHint,
          activeCommands: existingCmds
        });
        (rec.applyPack || []).forEach(c => {
          if (!c || !c.cmd || lowSet.has(c.cmd.toLowerCase())) return;
          const lintIf = Eng.checkConflictsAndOverload([...existingCmds, ...autoAppliedCmds, c.cmd]);
          if (!lintIf.conflicts.length && !lintIf.overload) {
            autoAppliedCmds.push(c.cmd);
            lowSet.add(c.cmd.toLowerCase());
          }
        });
        if (autoAppliedCmds.length) {
          augmentedRaw = `${rawUnifiedText} ${autoAppliedCmds.join(' ')}`.trim();
        }
        const audit = Eng.auditMissingElements({ text: augmentedRaw, style, aspectRatio: aspect });
        audit.items.forEach(it => {
          if (!it.ok && ['lighting_mood', 'camera_motion', 'atmosphere_vfx', 'subtitle_overlay', 'aspect_safe_zone', 'style_anchor'].includes(it.id)) {
            additions.push(it.fixAddition);
          }
        });
      }
      additions.push('MANDATORY VISIBILITY: illuminate walls, sky, mist, practical lamps, and character silhouettes with balanced ambient fill — NEVER render solid pitch-black #000000 screens behind subtitles');
      const compiled = Eng.compileFinalPrompt(augmentedRaw, { rawMode: false, acceptedAdditions: additions });
      if (compiled && compiled.compiledPrompt) unifiedText = compiled.compiledPrompt;
    }

    const story = effMode === 'edit' ? '' : unifiedText;
    const prompt = effMode === 'edit' ? unifiedText : '';

    const readyMediaRefs = state.attachedMediaRefs.filter(x => x && x.ref_id);
    if (!resumeRunId) {
      if (effMode === 'edit' && (!state.hasActiveVideo || !state.activeRunId)) {
        setStatusLog($('promptStatusLog'), 'Generate or load a video first before editing an active video.', 'error');
        return;
      }
      if (effMode === 'edit' && unifiedText.length < 3) {
        setStatusLog($('promptStatusLog'), 'Type your edit instruction (e.g., "Change Scene 2 background to a sunny park").', 'error');
        $('storyPromptInput')?.focus();
        return;
      }
      if (effMode !== 'edit' && unifiedText.length < 4 && !readyMediaRefs.length) {
        setStatusLog($('promptStatusLog'), 'Please write your story or prompt instructions, or attach reference media.', 'error');
        $('storyPromptInput')?.focus();
        return;
      }
    }

    const { provider, model } = getActiveModelPayload();
    const activeProv = state.providers.find(x => x.id === provider);
    const hasAnyVisionConnected = state.providers.some(x => x.connected && x.supports_vision);
    if (readyMediaRefs.length && !(activeProv && activeProv.connected && activeProv.supports_vision) && !hasAnyVisionConnected) {
      setStatusLog(
        $('promptStatusLog'),
        'Clone Video / attached media requires a vision/video model (e.g. Gemini Flash). Configure a Gemini API key or select a vision model.',
        'error'
      );
      return;
    }

    const parsedDur = parseDurationInput($('storyDurationInput').value);
    if (parsedDur === 600 && $('storyDurationInput').value.trim()) {
      const rawNum = parseFloat($('storyDurationInput').value);
      if (!Number.isNaN(rawNum) && rawNum > 600) {
        $('storyDurationInput').value = '10 min';
      }
    }
    const myJobId = 'job_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
    const ctrl = new AbortController();
    state.currentJobId = myJobId;
    state.abortController = ctrl;
    const pendingAudioFile = state.attachedAudioFile;

    const payload = {
      story,
      prompt,
      provider,
      model,
      lang: $('storyLangSelect').value || 'english',
      aspect_ratio: $('storyAspectSelect').value,
      target_duration: parsedDur,
      handle: $('storyHandleInput').value.trim() || '@zuppo.ai4',
      use_base_template: false,
      style_tier: state.styleTier || '2d_classic',
      reference_ids: readyMediaRefs.map(x => x.ref_id),
      selected_characters: state.charAutoMatch ? [] : state.selectedCharacters,
      mode: resumeRunId ? effMode : (state.modeOverride || 'auto'),
      job_id: myJobId,
      active_run_id: effMode === 'edit' ? state.activeRunId : null,
      resume_run_id: resumeRunId || null,
      selected_clip_id: state.selectedClipUid || '',
      playhead_sec: state.playheadSec || 0
    };

    if (!state.hasActiveVideo && $('emptyPreviewState')) {
      $('emptyPreviewState').classList.add('hidden');
    }
    const initMsg = resumeRunId
      ? 'Resuming from saved checkpoint...'
      : (effMode === 'edit'
          ? 'Applying requested scene edit...'
          : (effMode === 'clone' ? 'Matching reference media & timeline...' : 'Planning scenes...'));
    const userPreviewTxt = (rawUnifiedText || prompt || story || 'Clone attached video/media').slice(0, 180);
    if (!resumeRunId) {
      appendUserChatBubble(userPreviewTxt, readyMediaRefs);
      if ($('storyPromptInput')) {
        $('storyPromptInput').value = '';
        autoResizePrompt();
        if (window.SlashCommandUI) window.SlashCommandUI.refreshComposerSlashBar();
      }
      if (readyMediaRefs.length) {
        clearTransientComposerAttachments(false);
        if (pendingAudioFile) state.attachedAudioFile = pendingAudioFile;
      }
    }
    const liveCard = createLiveGenerationCard(effMode, initMsg);
    startCircularProgressLoader(initMsg, resumeRunId ? resumePct : 2);

    try {
      const streamResp = await fetch('/api/studio/generate/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal
      });
      if (!streamResp.ok) {
        const errTxt = await streamResp.text();
        let detail = errTxt;
        try { detail = JSON.parse(errTxt).detail || errTxt; } catch {}
        const httpErr = new Error(detail || `Request failed (${streamResp.status})`);
        httpErr.status = streamResp.status;
        throw httpErr;
      }

      const reader = streamResp.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let res = null;
      let switchPopupShown = false;
      while (true) {
        if (state.cancelledJobIds.has(myJobId) || state.currentJobId !== myJobId) {
          return;
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (state.cancelledJobIds.has(myJobId) || state.currentJobId !== myJobId) {
          return;
        }
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const ln of lines) {
          const clean = ln.trim();
          if (!clean) continue;
          let evt = null;
          try { evt = JSON.parse(clean); } catch { continue; }
          if (evt.cancelled || evt.status === 'cancelled') {
            return;
          }
          if (evt.switchedToAdminApi && !switchPopupShown) {
            switchPopupShown = true;
            showAdminApiSwitchNotice(evt.switchMessage || '');
          }
          if (evt.error) {
            if (evt.checkpoint_run_id) state.lastCheckpointRunId = evt.checkpoint_run_id;
            const errObj = new Error(evt.detail || 'Generation failed.');
            errObj.status = Number(evt.status || 0);
            errObj.checkpointRunId = evt.checkpoint_run_id || '';
            errObj.checkpointPct = evt.checkpoint_pct || 80;
            throw errObj;
          }
          if (typeof evt.pct === 'number' && !evt.done) {
            advanceCircularProgress(evt.pct, evt.message || '');
            updateLiveGenerationCard(liveCard, { pct: evt.pct, stage: evt.stage || '', message: evt.message || '' });
          }
          if (evt.done && evt.result) {
            res = evt.result;
          }
        }
      }
      if (state.cancelledJobIds.has(myJobId) || state.currentJobId !== myJobId) {
        return;
      }
      if (!res) throw new Error('Generation stream ended before completion.');

      if (pendingAudioFile) {
        advanceCircularProgress(97, 'Syncing attached audio...');
        const fd = new FormData();
        fd.append('file', pendingAudioFile);
        await apiJson(`/api/studio/runs/${res.run_id}/audio`, { method: 'POST', body: fd });
      }
      if (state.cancelledJobIds.has(myJobId) || state.currentJobId !== myJobId) {
        return;
      }

      state.lastGeneratedStory = unifiedText;
      state.lastGeneratedPrompt = unifiedText;
      if (effMode === 'new' || effMode === 'clone') {
        state.selectedClipUid = '';
        state.playheadSec = 0;
        clearTransientComposerAttachments(true);
      }
      state.lastCheckpointRunId = '';
      state.modeOverride = null;
      if (res.switchedToAdminApi && !switchPopupShown) {
        switchPopupShown = true;
        showAdminApiSwitchNotice(res.switchMessage || '');
      }
      if (res.quota) renderQuotaPill(res.quota);
      state.activeRunId = res.run_id;
      state.hasActiveVideo = true;
      state.canUndo = Boolean(res.can_undo);
      state.canRedo = Boolean(res.can_redo);
      updateDetectedVideoCharacters(res.story_meta);
      updateDetectedIntentUI();
      updateHistoryButtonsUI();

      await finishCircularProgressLoader(true);
      updateLiveGenerationCard(liveCard, { pct: 100, done: true });
      updateSidebarModelLabel();
      if ((effMode === 'clone' || effMode === 'edit') && $('storyPromptInput')) {
        $('storyPromptInput').value = '';
        autoResizePrompt();
      }
      loadPreviewRun(res);
      await loadRunsHistory();

      const usedTag = res.provider === 'zuppo_local' ? 'Smart Engine (Zero-API)' : `${res.provider}/${res.model}`;
      const sm = res.story_meta || {};
      const charList = Object.values(sm.characters || {}).map(c => c.name || c.id).filter(Boolean);
      const summaryText = `Generated **"${res.title}"** (${res.duration}s • ${res.clips_count} scenes • ${res.aspect_ratio || '9:16'})${charList.length ? `\nCast: ${charList.join(', ')}` : ''}\n\n**Scenes built:**`;
      state.chatHistory.push({ role: 'assistant', text: summaryText });
      const genBubble = appendAiChatBubble({
        metaLabel: '',
        text: summaryText,
        scenes: sm.clips || [],
        recommendations: res.recommendations || []
      });
      attachInChatSlashAdvisory(genBubble, `${rawUnifiedText}\n${res.title || ''}`, autoAppliedCmds);
      if (res.backup_notice) {
        setStatusLog($('promptStatusLog'), `${res.backup_notice} (${res.duration}s • ${res.clips_count} scenes)`, 'warn', 6500);
      } else if (res.conflict_warning) {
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
      if (err && err.name === 'AbortError') {
        updateLiveGenerationCard(liveCard, { error: 'Generation cancelled.' });
        return;
      }
      if (state.cancelledJobIds.has(myJobId) || state.currentJobId !== myJobId) {
        updateLiveGenerationCard(liveCard, { error: 'Generation stopped.' });
        return;
      }
      updateLiveGenerationCard(liveCard, { error: err.message || 'Generation failed.' });
      await finishCircularProgressLoader(false);
      if (!state.hasActiveVideo && $('emptyPreviewState')) {
        $('emptyPreviewState').classList.remove('hidden');
      }
      const logEl = $('promptStatusLog');
      setStatusLog(logEl, `${err.message}`, 'error');
      const cpId = err.checkpointRunId || state.lastCheckpointRunId;
      if (cpId && logEl) {
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'toast-retry-btn';
        retryBtn.textContent = '↻ Retry Failed Step';
        retryBtn.onclick = ev => {
          ev.stopPropagation();
          runGeneration(cpId, err.checkpointPct || 80);
        };
        logEl.appendChild(retryBtn);
      }
      if (isDailyLimitErrorMessage(err.message)) {
        showLimitReachedPopup(err.message);
      } else {
        showErrorReasonPopup(err.message, {
          status: err.status || 0,
          context: 'generate',
          onRetry: cpId ? () => runGeneration(cpId, err.checkpointPct || 80) : null
        });
      }
    } finally {
      if (state.currentJobId === myJobId) {
        state.currentJobId = '';
        state.abortController = null;
        if (state.isGenerating) setGeneratingButtonState(false);
      }
    }
  }

  $('generateVideoBtn').onclick = () => {
    if (state.isGenerating) cancelActiveGeneration();
    else runGeneration();
  };
  if ($('centerStopGenBtn')) {
    $('centerStopGenBtn').onclick = () => cancelActiveGeneration();
  }

  if ($('storyPromptInput')) {
    $('storyPromptInput').addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        if (!state.isGenerating) runGeneration();
      } else if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (state.isGenerating || state.isChatting) return;
        const txt = ($('storyPromptInput').value || '').trim();
        const hasMedia = state.attachedMediaRefs.length > 0 || pendingUploadPromises.size > 0;
        const isChatQuestion = /\?\s*$/.test(txt)
          || /^(what|who|where|when|why|how|which|explain|describe|analyze|summarise|summarize|tell me|kya|kaise|kaun|kon|kahan|kab|kyu|kyun|batao|bata|samjhao)\b/i.test(txt);
        const wantsDirectCloneOrEdit = (hasMedia || state.modeOverride === 'clone' || state.modeOverride === 'edit') && !isChatQuestion;
        if (wantsDirectCloneOrEdit) {
          runGeneration();
        } else {
          sendAiChatMessage();
        }
      }
    });
  }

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
    state.hasActiveVideo = true;
    setHeaderVideoTitle(run.title || run.story_meta?.title || '');
    if (typeof run.can_undo === 'boolean') state.canUndo = run.can_undo;
    if (typeof run.can_redo === 'boolean') state.canRedo = run.can_redo;
    updateDetectedIntentUI();
    updateHistoryButtonsUI();
    const ratio = run.aspect_ratio || $('storyAspectSelect').value || '9:16';
    $('storyAspectSelect').value = ratio;
    $('emptyPreviewState').classList.add('hidden');
    $('exportBar').classList.add('hidden');

    const frame = $('previewFrame');
    frame.classList.remove('hidden');
    const basePreviewUrl = run.preview_url || `/preview/${encodeURIComponent(run.run_id)}`;
    frame.src = `${basePreviewUrl}${basePreviewUrl.includes('?') ? '&' : '?'}_t=${Date.now()}`;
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
      if (!state.activeRunId) return;
      const a = document.createElement('a');
      a.href = `/api/studio/runs/${encodeURIComponent(state.activeRunId)}/export-userscript`;
      a.download = `${state.activeRunId}.user.js`;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => a.remove(), 5000);
    };
  }
  if ($('openImportScriptBtn') && $('importScriptFileInput')) {
    $('openImportScriptBtn').onclick = () => {
      closeActionsPopup();
      $('importScriptFileInput').click();
    };
    $('importScriptFileInput').onchange = async e => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      const text = await f.text();
      if (!window.confirm(`Mount verified script "${f.name}" into the sandboxed preview & timeline?`)) return;
      try {
        const res = await apiJson('/api/studio/import-script', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            script: text,
            handle: $('storyHandleInput')?.value.trim() || '@zuppo.ai4',
            lang: $('storyLangSelect')?.value || 'english',
            aspect_ratio: $('storyAspectSelect')?.value || '9:16'
          })
        });
        updateDetectedVideoCharacters(res.story_meta);
        loadPreviewRun(res);
        await loadRunsHistory();
        setStatusLog($('promptStatusLog'), `✓ Imported "${res.title}" (${res.clips_count} scenes)`, 'ok', 4500);
      } catch (err) {
        setStatusLog($('promptStatusLog'), `Import failed: ${err.message}`, 'error');
        showErrorReasonPopup(err.message, { context: 'import' });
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
    } else if (msg.type === 'QUOTA_UPDATE' && msg.quota) {
      renderQuotaPill(msg.quota);
    } else if (msg.type === 'EXPORT_DONE') {
      $('exportBar').classList.remove('hidden');
      $('exportBarText').textContent = `${msg.message || 'Download complete!'} (${msg.sizeMb || ''} MB .${msg.ext || 'mp4'})`;
      $('exportBarFill').style.width = '100%';
      setTimeout(() => $('exportBar').classList.add('hidden'), 5000);
    } else if (msg.type === 'EXPORT_ERROR') {
      $('exportBar').classList.remove('hidden');
      $('exportBarText').textContent = msg.message || 'Export failed';
      $('exportBarFill').style.width = '0%';
      setStatusLog($('promptStatusLog'), msg.message || 'Video download failed.', 'error', 6500);
      if (msg.status === 429 || msg.code === 'LIMIT_REACHED' || isDailyLimitErrorMessage(msg.message)) {
        showLimitReachedPopup(msg.message || '');
      } else {
        showErrorReasonPopup(msg.message || 'Video export failed.', { status: msg.status || 0, context: 'export' });
      }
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
      showErrorReasonPopup(err.message, { context: 'extract' });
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
      if ($('storyPromptInput')) $('storyPromptInput').value = txt;
      state.modeOverride = 'new';
      updateDetectedIntentUI();
      autoResizePrompt();
      $('urlExtractorModal').classList.add('hidden');
      setStatusLog($('promptStatusLog'), '✓ Extracted story added to prompt — add style instructions or click → to generate!', 'ok');
    }
  };

  function initFloatingWhatsappWidget() {
    const widget = $('waFloatWidget');
    const chatBox = $('waFloatChatBox');
    const toggleBtn = $('waFloatToggleBtn');
    const closeBtn = $('waFloatCloseBtn');
    const dragHdr = $('waFloatDragHandle');
    const quickInp = $('waFloatQuickMsg');
    const sendBtn = $('loginWhatsappBtn');
    if (!widget || !chatBox || !toggleBtn) return;
    if (window.innerWidth <= 980) chatBox.classList.add('hidden');

    const baseDefaultMsg = 'Hello Admin, I want to purchase a Zuppo AI Video Studio account (Unique ID / Premium Plan). Please share details.';
    function syncWaHref() {
      if (!sendBtn) return;
      const typed = (quickInp?.value || '').trim();
      const text = typed || baseDefaultMsg;
      sendBtn.href = `https://wa.me/918700822791?text=${encodeURIComponent(text)}`;
    }
    if (quickInp) {
      quickInp.addEventListener('input', syncWaHref);
      quickInp.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          syncWaHref();
          if (sendBtn && sendBtn.href) window.open(sendBtn.href, '_blank', 'noopener,noreferrer');
        }
      });
    }

    let isDragging = false;
    let draggedMoved = false;
    let startX = 0, startY = 0, origLeft = 0, origTop = 0;

    function beginDrag(e) {
      if (e.target.closest('#waFloatCloseBtn')) return;
      const rect = widget.getBoundingClientRect();
      isDragging = true;
      draggedMoved = false;
      startX = e.clientX;
      startY = e.clientY;
      origLeft = rect.left;
      origTop = rect.top;
      widget.style.right = 'auto';
      widget.style.bottom = 'auto';
      widget.style.left = `${origLeft}px`;
      widget.style.top = `${origTop}px`;
    }

    function onDragMove(e) {
      if (!isDragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) draggedMoved = true;
      if (!draggedMoved) return;
      const rect = widget.getBoundingClientRect();
      const maxL = Math.max(8, window.innerWidth - rect.width - 8);
      const maxT = Math.max(8, window.innerHeight - rect.height - 8);
      const nextL = Math.max(8, Math.min(maxL, origLeft + dx));
      const nextT = Math.max(8, Math.min(maxT, origTop + dy));
      widget.style.left = `${nextL}px`;
      widget.style.top = `${nextT}px`;
    }

    function endDrag() {
      isDragging = false;
      setTimeout(() => { draggedMoved = false; }, 30);
    }

    if (dragHdr) dragHdr.addEventListener('pointerdown', beginDrag);
    toggleBtn.addEventListener('pointerdown', beginDrag);
    window.addEventListener('pointermove', onDragMove);
    window.addEventListener('pointerup', endDrag);

    toggleBtn.addEventListener('click', () => {
      if (draggedMoved) return;
      chatBox.classList.toggle('hidden');
      const badge = widget.querySelector('.wa-toggle-badge');
      if (badge && !chatBox.classList.contains('hidden')) badge.classList.add('hidden');
      if (!chatBox.classList.contains('hidden') && widget.style.left) {
        requestAnimationFrame(() => {
          const r = widget.getBoundingClientRect();
          const maxL = Math.max(8, window.innerWidth - r.width - 8);
          const maxT = Math.max(8, window.innerHeight - r.height - 8);
          widget.style.left = `${Math.max(8, Math.min(maxL, r.left))}px`;
          widget.style.top = `${Math.max(8, Math.min(maxT, r.top))}px`;
        });
      }
    });
    if (closeBtn) {
      closeBtn.addEventListener('click', () => {
        chatBox.classList.add('hidden');
      });
    }
  }

  initFloatingWhatsappWidget();
  renderShowcasePlatformTabs();
  renderHomeShowcaseStage();
  loadPublicSocialShowcase();
  checkAuthAndBoot();
})();
