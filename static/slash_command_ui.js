/**
 * PART 2 UI: INLINE `/` AUTOCOMPLETE, INTERACTIVE CHIPS, CONFLICT GUARD,
 * LIGHT-GRADIENT SINGLE-SCREEN SLASH STUDIO & DRAGGABLE FLOATING ADVISOR
 */
(function (root) {
  'use strict';

  const Eng = () => root.SlashCommandEngine;
  const $ = id => document.getElementById(id);

  const uiState = {
    activeTab: 'advisor', // 'library' | 'advisor' | 'checklist' | 'packs'
    railCollapsed: false,
    isFloating: false,
    rawMode: false,
    searchQuery: '',
    selectedCategory: 'All',
    acceptedAdditions: [],
    lastRecommendations: null,
    acMatches: [],
    acIndex: 0,
    acStartPos: -1,
    acEndPos: -1,
    acTargetEl: null,
    modalMounted: false,
    activeChipPopover: null
  };

  function getHostPromptEl() {
    return $('storyPromptInput');
  }

  function getStudioContextPayload() {
    const promptEl = getHostPromptEl();
    const text = (promptEl?.value || '').trim();
    const aspectRatio = $('storyAspectSelect')?.value || '9:16';
    const durStr = $('storyDurationInput')?.value || '';
    const durNum = parseFloat(durStr) || 0;
    const activeTierBtn = document.querySelector('#styleTierRow .tier-pill.active');
    const style = activeTierBtn ? (activeTierBtn.dataset.tier || activeTierBtn.textContent.trim()) : '2d_classic';
    return {
      text,
      style,
      aspectRatio,
      duration: durNum,
      activeCommands: Eng().extractSlashCommands(text)
    };
  }

  function setHostPromptText(nextText) {
    const el = getHostPromptEl();
    if (!el) return;
    el.value = nextText;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    refreshComposerSlashBar();
    if (uiState.modalMounted) refreshStudioViews();
  }

  function insertCommandAtEndOrCursor(cmdName, targetEl = null) {
    const el = targetEl || getHostPromptEl();
    if (!el) return;
    const cur = String(el.value || '');
    const existing = Eng().extractSlashCommands(cur).map(c => c.toLowerCase());
    if (!existing.includes(cmdName.toLowerCase())) {
      const sep = cur.trim().length && !cur.endsWith(' ') && !cur.endsWith('\n') ? ' ' : '';
      el.value = cur + sep + cmdName + ' ';
      Eng().recordRecentCommand(cmdName);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
    refreshComposerSlashBar();
    if (uiState.modalMounted) refreshStudioViews();
  }

  function removeCommandFromText(cmdName) {
    const el = getHostPromptEl();
    if (!el) return;
    const esc = cmdName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const next = el.value.replace(new RegExp(`(^|\\s)${esc}(?=\\s|$)`, 'gi'), ' ').replace(/\s{2,}/g, ' ').trimStart();
    setHostPromptText(next);
  }

  function swapCommandInText(oldCmd, newCmd) {
    const el = getHostPromptEl();
    if (!el) return;
    const esc = oldCmd.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const next = el.value.replace(new RegExp(`(^|\\s)${esc}(?=\\s|$)`, 'gi'), `$1${newCmd}`);
    Eng().recordRecentCommand(newCmd);
    setHostPromptText(next);
  }

  // =========================================================================
  // 1. INLINE `/` AUTOCOMPLETE POPUP
  // =========================================================================
  let acPopup = null;

  function ensureAutocompletePopup() {
    if (acPopup) return acPopup;
    acPopup = document.createElement('div');
    acPopup.id = 'slashAutocompletePopup';
    acPopup.className = 'sc-autocomplete-popup hidden';
    acPopup.innerHTML = `
      <div class="sc-ac-hdr">
        <span>⌘ Slash Commands</span>
        <span style="font-weight:500;color:#475569;">↑↓ • Enter/Tab</span>
      </div>
      <div class="sc-ac-list" id="slashAutocompleteList"></div>
    `;
    document.body.appendChild(acPopup);
    document.addEventListener('mousedown', e => {
      if (acPopup && !acPopup.classList.contains('hidden') && !acPopup.contains(e.target) && e.target !== uiState.acTargetEl) {
        hideAutocomplete();
      }
    });
    return acPopup;
  }

  function hideAutocomplete() {
    if (acPopup) acPopup.classList.add('hidden');
    uiState.acMatches = [];
    uiState.acStartPos = -1;
  }

  function detectSlashTokenAtCursor(el) {
    const pos = el.selectionStart ?? 0;
    const before = el.value.slice(0, pos);
    const m = before.match(/(?:^|\s)(\/[A-Za-z0-9_]*)$/);
    if (!m) return null;
    const tok = m[1];
    return {
      query: tok.slice(1).toLowerCase(),
      startPos: pos - tok.length,
      endPos: pos
    };
  }

  function renderAutocompleteList(el, tok) {
    const popup = ensureAutocompletePopup();
    const list = $('slashAutocompleteList');
    const all = Eng().getAllCommands();
    const q = tok.query;
    const favs = Eng().getFavoritesSet();

    const filtered = all.filter(c =>
      !q ||
      c.cmd.toLowerCase().includes(q) ||
      c.shortDesc.toLowerCase().includes(q) ||
      c.category.toLowerCase().includes(q) ||
      c.tags.some(t => t.includes(q))
    ).slice(0, 36);

    if (!filtered.length) {
      hideAutocomplete();
      return;
    }

    uiState.acMatches = filtered;
    uiState.acIndex = 0;
    uiState.acStartPos = tok.startPos;
    uiState.acEndPos = tok.endPos;
    uiState.acTargetEl = el;

    // Group matches by category
    const grouped = new Map();
    filtered.forEach(c => {
      if (!grouped.has(c.category)) grouped.set(c.category, []);
      grouped.get(c.category).push(c);
    });

    list.innerHTML = '';
    let flatIdx = 0;
    grouped.forEach((items, catName) => {
      const catEl = document.createElement('div');
      catEl.className = 'sc-ac-cat';
      catEl.textContent = catName;
      list.appendChild(catEl);

      items.forEach(cmd => {
        const myIdx = flatIdx++;
        const row = document.createElement('div');
        row.className = `sc-ac-item${myIdx === 0 ? ' active' : ''}`;
        row.dataset.idx = String(myIdx);
        const isFav = favs.has(cmd.cmd.toLowerCase());
        const pairHint = cmd.pairsWellWith?.[0] ? `<span class="sc-badge pair">+ ${cmd.pairsWellWith[0]}</span>` : '';
        row.innerHTML = `
          <div class="sc-ac-item-top">
            <span class="sc-ac-cmd">${isFav ? '★ ' : ''}${cmd.cmd}</span>
            <span class="sc-ac-badges">
              <span class="sc-badge ${cmd.priority === 'core' ? 'core' : ''}">${cmd.priority}</span>
              ${pairHint}
            </span>
          </div>
          <div class="sc-ac-desc">${cmd.shortDesc}</div>
        `;
        row.title = `Expansion: ${cmd.promptExpansion}\nPairs: ${(cmd.pairsWellWith || []).join(', ') || 'Any'}`;
        row.onmouseenter = () => highlightAcIndex(myIdx);
        row.onmousedown = ev => {
          ev.preventDefault();
          applyAutocompleteSelection(myIdx);
        };
        list.appendChild(row);
      });
    });

    const rect = el.getBoundingClientRect();
    popup.classList.remove('hidden');
    const popH = Math.min(290, popup.offsetHeight || 260);
    const topPos = rect.top > popH + 14 ? (rect.top - popH - 6) : Math.min(window.innerHeight - popH - 10, rect.bottom + 6);
    popup.style.left = `${Math.max(10, Math.min(window.innerWidth - 352, rect.left))}px`;
    popup.style.top = `${Math.max(10, topPos)}px`;
  }

  function highlightAcIndex(idx) {
    uiState.acIndex = Math.max(0, Math.min(uiState.acMatches.length - 1, idx));
    const list = $('slashAutocompleteList');
    if (!list) return;
    list.querySelectorAll('.sc-ac-item').forEach(node => {
      const active = Number(node.dataset.idx) === uiState.acIndex;
      node.classList.toggle('active', active);
      if (active) node.scrollIntoView({ block: 'nearest' });
    });
  }

  function applyAutocompleteSelection(idx = uiState.acIndex) {
    const cmdObj = uiState.acMatches[idx];
    const el = uiState.acTargetEl || getHostPromptEl();
    if (!cmdObj || !el || uiState.acStartPos < 0) return;

    const before = el.value.slice(0, uiState.acStartPos);
    const after = el.value.slice(uiState.acEndPos);
    const inserted = `${cmdObj.cmd} `;
    el.value = before + inserted + after.replace(/^\s+/, '');
    const nextPos = before.length + inserted.length;
    el.focus();
    el.setSelectionRange(nextPos, nextPos);
    Eng().recordRecentCommand(cmdObj.cmd);
    hideAutocomplete();
    el.dispatchEvent(new Event('input', { bubbles: true }));
    refreshComposerSlashBar();
  }

  function bindInputSlashHooks(el) {
    if (!el || el.dataset.slashHooked === '1') return;
    el.dataset.slashHooked = '1';

    el.addEventListener('input', () => {
      const tok = detectSlashTokenAtCursor(el);
      if (tok) renderAutocompleteList(el, tok);
      else hideAutocomplete();
      if (el === getHostPromptEl()) {
        refreshComposerSlashBar();
        if (uiState.modalMounted && ! $('slashStudioBackdrop')?.classList.contains('hidden')) {
          refreshStudioViews();
        }
      }
    });

    // Capture-phase keydown so Enter/Tab picks autocomplete item cleanly before app.js submits!
    el.addEventListener('keydown', e => {
      if (!acPopup || acPopup.classList.contains('hidden') || !uiState.acMatches.length) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopImmediatePropagation();
        highlightAcIndex((uiState.acIndex + 1) % uiState.acMatches.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopImmediatePropagation();
        highlightAcIndex((uiState.acIndex - 1 + uiState.acMatches.length) % uiState.acMatches.length);
      } else if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        e.stopImmediatePropagation();
        applyAutocompleteSelection(uiState.acIndex);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        hideAutocomplete();
      }
    }, true);
  }

  // =========================================================================
  // 2. CLICKABLE TAG CHIPS & REAL-TIME CONFLICT/OVERLOAD LINTER IN COMPOSER
  // =========================================================================
  function closeChipPopover() {
    if (uiState.activeChipPopover) {
      uiState.activeChipPopover.remove();
      uiState.activeChipPopover = null;
    }
  }

  function openChipPopover(chipEl, cmdName) {
    closeChipPopover();
    const def = Eng().findCommand(cmdName) || {
      cmd: cmdName,
      shortDesc: 'Custom or uncatalogued command tag',
      pairsWellWith: [],
      category: ''
    };
    const favs = Eng().getFavoritesSet();
    const isFav = favs.has(cmdName.toLowerCase());

    const pop = document.createElement('div');
    pop.className = 'sc-chip-popover';
    const altCmd = (def.pairsWellWith || [])[0] || '/SlowDollyIn';
    pop.innerHTML = `
      <div class="sc-chip-popover-hdr">
        <span>${def.cmd}</span>
        <button type="button" class="sc-pop-btn" id="scPopCloseBtn" style="padding:1px 6px;">×</button>
      </div>
      <div class="sc-chip-popover-desc">${def.shortDesc}</div>
      <div class="sc-chip-popover-actions">
        <button type="button" class="sc-pop-btn" id="scPopSwapBtn">⇄ Swap → ${altCmd}</button>
        <button type="button" class="sc-pop-btn" id="scPopFavBtn">${isFav ? '★ Favorited' : '☆ Favorite'}</button>
        <button type="button" class="sc-pop-btn danger" id="scPopDelBtn">Remove</button>
      </div>
    `;
    document.body.appendChild(pop);
    uiState.activeChipPopover = pop;

    const r = chipEl.getBoundingClientRect();
    pop.style.left = `${Math.max(10, Math.min(window.innerWidth - 252, r.left))}px`;
    pop.style.top = `${Math.max(10, r.top - (pop.offsetHeight || 115) - 6)}px`;

    pop.querySelector('#scPopCloseBtn').onclick = () => closeChipPopover();
    pop.querySelector('#scPopSwapBtn').onclick = () => {
      swapCommandInText(cmdName, altCmd);
      closeChipPopover();
    };
    pop.querySelector('#scPopFavBtn').onclick = () => {
      Eng().toggleFavorite(cmdName);
      closeChipPopover();
      if (uiState.modalMounted) refreshStudioViews();
    };
    pop.querySelector('#scPopDelBtn').onclick = () => {
      removeCommandFromText(cmdName);
      closeChipPopover();
    };
  }

  function refreshComposerSlashBar() {
    const bar = $('composerSlashBar');
    const chipsEl = $('composerSlashChips');
    const lintEl = $('composerSlashLint');
    if (!bar || !chipsEl || !lintEl) return;

    const promptText = getHostPromptEl()?.value || '';
    const activeCmds = Eng().extractSlashCommands(promptText);
    if (!activeCmds.length) {
      bar.classList.add('hidden');
      chipsEl.innerHTML = '';
      lintEl.innerHTML = '';
      lintEl.classList.add('hidden');
      return;
    }

    bar.classList.remove('hidden');
    const lint = Eng().checkConflictsAndOverload(activeCmds);
    const conflictSet = new Set();
    lint.conflicts.forEach(cf => {
      conflictSet.add(cf.cmdA.toLowerCase());
      conflictSet.add(cf.cmdB.toLowerCase());
    });

    chipsEl.innerHTML = '';
    activeCmds.forEach(cmdName => {
      const chip = document.createElement('span');
      chip.className = `sc-chip${conflictSet.has(cmdName.toLowerCase()) ? ' is-conflict' : ''}`;
      const lbl = document.createElement('span');
      lbl.textContent = cmdName;
      const x = document.createElement('span');
      x.className = 'sc-chip-x';
      x.textContent = '×';
      x.title = `Remove ${cmdName}`;
      x.onclick = ev => {
        ev.stopPropagation();
        removeCommandFromText(cmdName);
      };
      chip.onclick = () => openChipPopover(chip, cmdName);
      chip.appendChild(lbl);
      chip.appendChild(x);
      chipsEl.appendChild(chip);
    });

    lintEl.innerHTML = '';
    if (!lint.hasIssues) {
      lintEl.classList.add('hidden');
    } else {
      lintEl.classList.remove('hidden');
      if (lint.overloadMessage) {
        const msg = document.createElement('span');
        msg.textContent = `⚠ ${lint.overloadMessage}`;
        lintEl.appendChild(msg);
      }
      lint.conflicts.forEach(cf => {
        const row = document.createElement('div');
        row.style.display = 'inline-flex';
        row.style.alignItems = 'center';
        row.style.gap = '5px';
        const txt = document.createElement('span');
        txt.textContent = `⚠ ${cf.cmdA} vs ${cf.cmdB}`;
        const kA = document.createElement('button');
        kA.type = 'button';
        kA.className = 'sc-lint-fix-btn';
        kA.textContent = `Keep ${cf.cmdA}`;
        kA.onclick = () => removeCommandFromText(cf.cmdB);
        const kB = document.createElement('button');
        kB.type = 'button';
        kB.className = 'sc-lint-fix-btn';
        kB.textContent = `Keep ${cf.cmdB}`;
        kB.onclick = () => removeCommandFromText(cf.cmdA);
        row.appendChild(txt);
        row.appendChild(kA);
        row.appendChild(kB);
        lintEl.appendChild(row);
      });
    }
  }

  // =========================================================================
  // 3. SINGLE-SCREEN LIGHT-GRADIENT STUDIO + DRAGGABLE FLOATING ADVISOR
  // =========================================================================
  function mountStudioModal() {
    if (uiState.modalMounted && $('slashStudioBackdrop')) return;
    uiState.modalMounted = true;

    const backdrop = document.createElement('div');
    backdrop.id = 'slashStudioBackdrop';
    backdrop.className = 'sc-studio-backdrop hidden';
    backdrop.innerHTML = `
      <div class="sc-studio-shell" id="slashStudioShell" role="dialog" aria-label="Smart Slash Command Studio">
        <div class="sc-studio-topbar" id="slashStudioDragHdr">
          <div class="sc-studio-brand">
            <button type="button" class="sc-btn" id="scToggleRailBtn" title="Collapse/Expand Sidebar" style="padding:0 8px;">☰</button>
            <span>⌘ Smart Slash Studio</span>
            <span class="sc-badge core" id="scDbCountBadge">56 cmds</span>
          </div>
          <div class="sc-toolbar-actions">
            <button type="button" class="sc-btn primary" id="scApplyPackBtn">✨ Apply Pack</button>
            <button type="button" class="sc-btn" id="scAutoAuditBtn">🩺 Auto-Audit</button>
            <button type="button" class="sc-btn" id="scImportTabBtn">📥 Import Pack</button>
            <button type="button" class="sc-btn" id="scCopyOutBtn">📋 Copy Output</button>
            <button type="button" class="sc-btn success" id="scSendGenBtn">🚀 Send to Generator</button>
            <button type="button" class="sc-btn" id="scFloatToggleBtn" title="Toggle Draggable Floating Advisor">📌 Float</button>
            <button type="button" class="sc-btn" id="scCloseStudioBtn" title="Close">&times;</button>
          </div>
        </div>

        <div class="sc-studio-body">
          <aside class="sc-nav-rail" id="scNavRail">
            <button type="button" class="sc-nav-btn active" data-tab="advisor"><span>✨</span><span class="sc-nav-lbl">Smart Advisor</span></button>
            <button type="button" class="sc-nav-btn" data-tab="library"><span>📚</span><span class="sc-nav-lbl">Command Library</span></button>
            <button type="button" class="sc-nav-btn" data-tab="checklist"><span>🩺</span><span class="sc-nav-lbl">Missing Checklist</span></button>
            <button type="button" class="sc-nav-btn" data-tab="packs"><span>📦</span><span class="sc-nav-lbl">Pack Manager</span></button>
          </aside>

          <main class="sc-center-pane">
            <div class="sc-scroll-pane" id="scCenterScroll"></div>
          </main>

          <aside class="sc-right-compile">
            <div class="sc-card-title" style="margin-bottom:0;">
              <span>⚡ Compiled Output</span>
              <label style="font-size:10.5px;font-weight:600;display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
                <input type="checkbox" id="scRawModeChk" /> Raw /tags
              </label>
            </div>
            <div id="scStudioLintBox"></div>
            <div class="sc-compile-box" id="scCompiledPromptBox"></div>
            <div style="font-size:10.5px;font-weight:800;color:#334155;">Technical Filter Metadata (CSS / WebGL / FFmpeg)</div>
            <div class="sc-meta-box" id="scCompiledMetaBox"></div>
            <div style="display:flex;gap:6px;">
              <button type="button" class="sc-btn" id="scSideCopyBtn" style="flex:1;justify-content:center;">📋 Copy</button>
              <button type="button" class="sc-btn success" id="scSideSendBtn" style="flex:1;justify-content:center;">🚀 Use Prompt</button>
            </div>
          </aside>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);

    // Drag support when floating
    let dragging = false, startX = 0, startY = 0, startL = 0, startT = 0;
    const shell = $('slashStudioShell');
    const hdr = $('slashStudioDragHdr');
    hdr.addEventListener('mousedown', e => {
      if (!uiState.isFloating || e.target.closest('button')) return;
      dragging = true;
      const r = shell.getBoundingClientRect();
      shell.style.position = 'fixed';
      shell.style.left = `${r.left}px`;
      shell.style.top = `${r.top}px`;
      shell.style.margin = '0';
      startX = e.clientX; startY = e.clientY;
      startL = r.left; startT = r.top;
    });
    window.addEventListener('mousemove', e => {
      if (!dragging) return;
      shell.style.left = `${Math.max(8, Math.min(window.innerWidth - 200, startL + (e.clientX - startX)))}px`;
      shell.style.top = `${Math.max(8, Math.min(window.innerHeight - 100, startT + (e.clientY - startY)))}px`;
    });
    window.addEventListener('mouseup', () => { dragging = false; });

    $('scCloseStudioBtn').onclick = () => closeStudioModal();
    backdrop.addEventListener('mousedown', e => {
      if (!uiState.isFloating && e.target === backdrop) closeStudioModal();
    });
    $('scToggleRailBtn').onclick = () => {
      uiState.railCollapsed = !uiState.railCollapsed;
      $('scNavRail').classList.toggle('collapsed', uiState.railCollapsed);
    };
    $('scFloatToggleBtn').onclick = () => {
      uiState.isFloating = !uiState.isFloating;
      backdrop.classList.toggle('is-floating', uiState.isFloating);
      if (!uiState.isFloating) {
        shell.style.position = ''; shell.style.left = ''; shell.style.top = ''; shell.style.margin = '';
      }
      $('scFloatToggleBtn').textContent = uiState.isFloating ? '🗖 Dock Full' : '📌 Float';
    };

    $('scNavRail').querySelectorAll('.sc-nav-btn').forEach(btn => {
      btn.onclick = () => switchStudioTab(btn.dataset.tab);
    });

    $('scRawModeChk').onchange = e => {
      uiState.rawMode = Boolean(e.target.checked);
      renderCompiledOutputDock();
    };

    // Toolbar single horizontal actions
    $('scApplyPackBtn').onclick = () => applyBalancedAdvisorPack();
    $('scAutoAuditBtn').onclick = () => {
      switchStudioTab('checklist');
      runSmartAdvisorHybrid();
    };
    $('scImportTabBtn').onclick = () => switchStudioTab('packs');
    $('scCopyOutBtn').onclick = () => copyCompiledOutput();
    $('scSideCopyBtn').onclick = () => copyCompiledOutput();
    $('scSendGenBtn').onclick = () => sendCompiledToGenerator();
    $('scSideSendBtn').onclick = () => sendCompiledToGenerator();
  }

  function switchStudioTab(tab) {
    uiState.activeTab = tab;
    $('scNavRail')?.querySelectorAll('.sc-nav-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    refreshStudioViews();
  }

  async function runSmartAdvisorHybrid() {
    const ctx = getStudioContextPayload();
    uiState.lastRecommendations = Eng().analyzeOfflineRecommendations(ctx);
    renderStudioCenter();
    // Optional Mode B LLM hook if user has an external API model selected in host app
    const modelSel = $('unifiedModelSelect')?.value || '';
    if (modelSel && !modelSel.startsWith('zuppo_local|')) {
      try {
        const [prov, mod] = modelSel.split('|');
        const res = await Eng().getAIRecommendations(ctx, async (payload, offline) => {
          const r = await fetch('/api/studio/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              provider: prov || 'gemini',
              model: mod || 'gemini-3.5-flash',
              message: `Recommend 4 compatible slash commands in JSON ONLY: {"coreLook":["/Cmd"],"cameraMovement":["/Cmd"],"editingPacing":["/Cmd"]} from available commands for scene="${payload.text.slice(0, 400)}", ratio="${payload.aspectRatio}", style="${payload.style}". No prose.`
            })
          });
          if (!r.ok) return null;
          const j = await r.json();
          const m = String(j.reply || '').match(/\{[\s\S]*\}/);
          return m ? JSON.parse(m[0]) : null;
        });
        uiState.lastRecommendations = res;
        if (uiState.activeTab === 'advisor') renderStudioCenter();
      } catch {}
    }
  }

  function applyBalancedAdvisorPack() {
    const ctx = getStudioContextPayload();
    const rec = uiState.lastRecommendations || Eng().analyzeOfflineRecommendations(ctx);
    uiState.lastRecommendations = rec;
    const pack = (rec.applyPack || []).slice(0, 5);
    pack.forEach(c => insertCommandAtEndOrCursor(c.cmd));
    refreshStudioViews();
  }

  function copyCompiledOutput() {
    const compiled = Eng().compileFinalPrompt(getHostPromptEl()?.value || '', {
      rawMode: uiState.rawMode,
      acceptedAdditions: uiState.acceptedAdditions
    });
    if (navigator.clipboard && compiled.compiledPrompt) {
      navigator.clipboard.writeText(compiled.compiledPrompt).catch(() => {});
    }
    const b = $('scCopyOutBtn');
    if (b) { b.textContent = '✓ Copied!'; setTimeout(() => { b.textContent = '📋 Copy Output'; }, 1500); }
  }

  function sendCompiledToGenerator() {
    const compiled = Eng().compileFinalPrompt(getHostPromptEl()?.value || '', {
      rawMode: uiState.rawMode,
      acceptedAdditions: uiState.acceptedAdditions
    });
    const el = getHostPromptEl();
    if (el && compiled.compiledPrompt) {
      setHostPromptText(compiled.compiledPrompt);
    }
    closeStudioModal();
    el?.focus();
  }

  function renderCompiledOutputDock() {
    const compiled = Eng().compileFinalPrompt(getHostPromptEl()?.value || '', {
      rawMode: uiState.rawMode,
      acceptedAdditions: uiState.acceptedAdditions
    });
    const box = $('scCompiledPromptBox');
    const metaBox = $('scCompiledMetaBox');
    const lintBox = $('scStudioLintBox');
    const cntBadge = $('scDbCountBadge');
    if (cntBadge) cntBadge.textContent = `${Eng().getAllCommands().length} cmds`;

    if (box) box.textContent = compiled.compiledPrompt || 'Type a scene description or apply a slash-command pack to see expanded production prose.';
    if (metaBox) {
      metaBox.textContent =
        `cssFilter: ${compiled.technicalMeta.cssFilter}\n` +
        `webglPresets: ${compiled.technicalMeta.webglPresets.join(', ') || 'none'}\n` +
        `ffmpegChain: ${compiled.technicalMeta.ffmpegChain}`;
    }
    if (lintBox) {
      if (!compiled.lint.hasIssues) {
        lintBox.innerHTML = `<div class="sc-badge pair" style="padding:4px 8px;">✓ ${compiled.lint.activeCount} tags clean &amp; compatible</div>`;
      } else {
        lintBox.innerHTML = '';
        if (compiled.lint.overloadMessage) {
          const w = document.createElement('div');
          w.className = 'sc-lint-banner';
          w.style.color = '#92400e';
          w.textContent = compiled.lint.overloadMessage;
          lintBox.appendChild(w);
        }
        compiled.lint.conflicts.forEach(cf => {
          const w = document.createElement('div');
          w.className = 'sc-lint-banner';
          w.style.color = '#991b1b';
          w.textContent = `⚠ ${cf.reason}`;
          lintBox.appendChild(w);
        });
      }
    }
  }

  function renderStudioCenter() {
    const scroll = $('scCenterScroll');
    if (!scroll) return;
    scroll.innerHTML = '';
    const ctx = getStudioContextPayload();

    if (uiState.activeTab === 'advisor') {
      const rec = uiState.lastRecommendations || Eng().analyzeOfflineRecommendations(ctx);
      uiState.lastRecommendations = rec;

      const hdrCard = document.createElement('div');
      hdrCard.className = 'sc-card';
      hdrCard.innerHTML = `
        <div class="sc-card-title">
          <span>✨ Consolidated Smart Advisor (${rec.source === 'llm_hybrid_mode_b' ? 'Hybrid AI + Rules' : 'Offline Rule Engine'})</span>
          <span class="sc-badge core">${rec.detectedGenres.join(' • ')}</span>
        </div>
        <div style="font-size:11.5px;color:#475569;margin-bottom:8px;">
          Analyzes your scene text, active style (<b>${ctx.style}</b>), ratio (<b>${ctx.aspectRatio}</b>), and pacing to suggest 3–5 conflict-free commands.
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <button type="button" class="sc-btn primary" id="scRecApplyAllBtn">✨ One-Click Apply Pack (${rec.applyPack.map(c => c.cmd).join(' ')})</button>
          <button type="button" class="sc-btn" id="scRecRefreshBtn">↻ Re-Analyze Scene</button>
        </div>
      `;
      scroll.appendChild(hdrCard);
      hdrCard.querySelector('#scRecApplyAllBtn').onclick = () => applyBalancedAdvisorPack();
      hdrCard.querySelector('#scRecRefreshBtn').onclick = () => runSmartAdvisorHybrid();

      const buckets = [
        { title: '🎨 Recommended Core Look (Color / Lighting / Mood)', items: rec.coreLook },
        { title: '🎥 Camera & Movement (Framing / Lens / Motion)', items: rec.cameraMovement },
        { title: '✂ Editing & Pacing (Cuts / Captions / Audio)', items: rec.editingPacing }
      ];
      buckets.forEach(b => {
        const card = document.createElement('div');
        card.className = 'sc-card';
        card.innerHTML = `<div class="sc-card-title"><span>${b.title}</span></div><div class="sc-cmd-grid"></div>`;
        const grid = card.querySelector('.sc-cmd-grid');
        b.items.forEach(cmd => grid.appendChild(buildCommandCardEl(cmd, ctx.activeCommands)));
        scroll.appendChild(card);
      });
      return;
    }

    if (uiState.activeTab === 'library') {
      const filterCard = document.createElement('div');
      filterCard.className = 'sc-card';
      filterCard.innerHTML = `
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <input type="text" class="sc-input" id="scLibSearchInput" placeholder="Search 8 categories, tags (e.g. rain, 3d, slow, 24fps)..." style="flex:1;min-width:180px;" />
          <select class="sc-select" id="scLibCatSelect" style="width:220px;">
            <option value="All">All 8 Categories (${Eng().getAllCommands().length})</option>
            <option value="Favorites">★ Favorites</option>
            <option value="Recent">🕒 Recently Used</option>
            ${Eng().CATEGORIES.map(c => `<option value="${c}">${c}</option>`).join('')}
          </select>
        </div>
      `;
      scroll.appendChild(filterCard);
      const sIn = filterCard.querySelector('#scLibSearchInput');
      const cSel = filterCard.querySelector('#scLibCatSelect');
      sIn.value = uiState.searchQuery;
      cSel.value = uiState.selectedCategory;

      const gridWrap = document.createElement('div');
      gridWrap.className = 'sc-cmd-grid';
      scroll.appendChild(gridWrap);

      const renderLibItems = () => {
        const q = uiState.searchQuery.trim().toLowerCase();
        const cat = uiState.selectedCategory;
        const favs = Eng().getFavoritesSet();
        const recSet = new Set(Eng().getRecentCommands().map(x => x.toLowerCase()));
        let list = Eng().getAllCommands();
        if (cat === 'Favorites') list = list.filter(c => favs.has(c.cmd.toLowerCase()));
        else if (cat === 'Recent') list = list.filter(c => recSet.has(c.cmd.toLowerCase()));
        else if (cat !== 'All') list = list.filter(c => c.category === cat);
        if (q) {
          list = list.filter(c =>
            c.cmd.toLowerCase().includes(q) ||
            c.shortDesc.toLowerCase().includes(q) ||
            c.tags.some(t => t.includes(q))
          );
        }
        gridWrap.innerHTML = '';
        list.slice(0, 120).forEach(cmd => gridWrap.appendChild(buildCommandCardEl(cmd, ctx.activeCommands)));
      };

      sIn.oninput = e => { uiState.searchQuery = e.target.value; renderLibItems(); };
      cSel.onchange = e => { uiState.selectedCategory = e.target.value; renderLibItems(); };
      renderLibItems();
      return;
    }

    if (uiState.activeTab === 'checklist') {
      const audit = Eng().auditMissingElements(ctx);
      const card = document.createElement('div');
      card.className = 'sc-card';
      card.innerHTML = `
        <div class="sc-card-title">
          <span>🩺 "What's Missing in Your Video" Audit</span>
          <span class="sc-badge ${audit.scorePct >= 75 ? 'pair' : 'core'}">${audit.passedCount}/${audit.totalCount} Ready (${audit.scorePct}%)</span>
        </div>
        <div style="display:flex;flex-direction:column;gap:7px;" id="scChecklistRows"></div>
      `;
      const rows = card.querySelector('#scChecklistRows');
      audit.items.forEach(it => {
        const r = document.createElement('div');
        r.className = `sc-audit-row ${it.ok ? 'is-ok' : 'is-warn'}`;
        r.innerHTML = `
          <div style="flex:1;">
            <div style="font-size:12px;font-weight:800;color:#0f172a;">${it.ok ? '✓' : '⚠'} ${it.label}</div>
            <div style="font-size:11px;color:#475569;margin-top:2px;">${it.ok ? 'Covered in your prompt / settings.' : it.warn}</div>
          </div>
          ${it.ok ? '' : `<button type="button" class="sc-btn primary" style="height:26px;font-size:10.5px;">${it.fixLabel}</button>`}
        `;
        if (!it.ok) {
          r.querySelector('button').onclick = () => {
            if (!uiState.acceptedAdditions.includes(it.fixAddition)) {
              uiState.acceptedAdditions.push(it.fixAddition);
            }
            const cur = getHostPromptEl()?.value || '';
            setHostPromptText(cur ? `${cur.trim()} ${it.fixAddition}` : it.fixAddition);
          };
        }
        rows.appendChild(r);
      });
      scroll.appendChild(card);
      return;
    }

    if (uiState.activeTab === 'packs') {
      const impCard = document.createElement('div');
      impCard.className = 'sc-card';
      impCard.innerHTML = `
        <div class="sc-card-title"><span>📦 Bulk Import JSON / CSV Command Pack (650+ Handbook Ready)</span></div>
        <div style="font-size:11px;color:#475569;margin-bottom:8px;">Upload a <code>.json</code> or <code>.csv</code> command pack or paste JSON/CSV rows below. Persists cleanly in <code>localStorage</code>.</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;">
          <input type="file" id="scPackFileInput" accept=".json,.csv,.txt" style="display:none;" />
          <button type="button" class="sc-btn primary" id="scUploadPackBtn">📂 Upload JSON / CSV File</button>
          <button type="button" class="sc-btn" id="scDownloadTemplateBtn">⬇ Sample JSON Template</button>
        </div>
        <textarea id="scPackPasteInput" class="sc-textarea" rows="4" placeholder='Paste JSON array or CSV rows: cmd,category,shortDesc,promptExpansion,tags,conflictsWith,pairsWellWith,priority'></textarea>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px;">
          <span id="scImportStatusMsg" style="font-size:11px;font-weight:700;color:#059669;"></span>
          <button type="button" class="sc-btn success" id="scImportPasteBtn">Import Pasted Pack</button>
        </div>
      `;
      scroll.appendChild(impCard);

      impCard.querySelector('#scUploadPackBtn').onclick = () => impCard.querySelector('#scPackFileInput').click();
      impCard.querySelector('#scPackFileInput').onchange = async e => {
        const f = e.target.files?.[0];
        if (!f) return;
        try {
          const txt = await f.text();
          const res = Eng().importCommandPack(txt, f.name);
          impCard.querySelector('#scImportStatusMsg').textContent = `✓ Imported ${res.importedCount} commands (Total: ${res.totalCommands})`;
          refreshStudioViews();
        } catch (err) {
          impCard.querySelector('#scImportStatusMsg').style.color = '#b91c1c';
          impCard.querySelector('#scImportStatusMsg').textContent = err.message;
        }
      };
      impCard.querySelector('#scImportPasteBtn').onclick = () => {
        const txt = impCard.querySelector('#scPackPasteInput').value.trim();
        if (!txt) return;
        try {
          const res = Eng().importCommandPack(txt, 'Pasted Pack');
          impCard.querySelector('#scImportStatusMsg').style.color = '#059669';
          impCard.querySelector('#scImportStatusMsg').textContent = `✓ Imported ${res.importedCount} commands (Total: ${res.totalCommands})`;
          refreshStudioViews();
        } catch (err) {
          impCard.querySelector('#scImportStatusMsg').style.color = '#b91c1c';
          impCard.querySelector('#scImportStatusMsg').textContent = err.message;
        }
      };
      impCard.querySelector('#scDownloadTemplateBtn').onclick = () => {
        const sample = JSON.stringify(Eng().STARTER_COMMANDS.slice(0, 4), null, 2);
        const blob = new Blob([sample], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'slash_commands_template.json';
        a.click();
      };

      // Quick single custom command creator
      const addCard = document.createElement('div');
      addCard.className = 'sc-card';
      addCard.innerHTML = `
        <div class="sc-card-title"><span>➕ Create Custom Slash Command</span></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:6px;">
          <input type="text" class="sc-input" id="scNewCmdName" placeholder="/MyCustomLook" />
          <select class="sc-select" id="scNewCmdCat">${Eng().CATEGORIES.map(c => `<option value="${c}">${c}</option>`).join('')}</select>
        </div>
        <input type="text" class="sc-input" id="scNewCmdDesc" placeholder="Short effect description..." style="margin-bottom:6px;" />
        <input type="text" class="sc-input" id="scNewCmdExp" placeholder="Detailed English prompt expansion..." style="margin-bottom:6px;" />
        <button type="button" class="sc-btn primary" id="scSaveNewCmdBtn">💾 Save Custom Command</button>
      `;
      scroll.appendChild(addCard);
      addCard.querySelector('#scSaveNewCmdBtn').onclick = () => {
        const cmd = addCard.querySelector('#scNewCmdName').value.trim();
        const cat = addCard.querySelector('#scNewCmdCat').value;
        const shortDesc = addCard.querySelector('#scNewCmdDesc').value.trim();
        const promptExpansion = addCard.querySelector('#scNewCmdExp').value.trim() || shortDesc;
        if (!cmd || !shortDesc) return;
        Eng().addCustomCommand({ cmd, category: cat, shortDesc, promptExpansion, priority: 'enhancement' });
        refreshStudioViews();
      };
    }
  }

  function buildCommandCardEl(cmdObj, activeList) {
    const isActive = activeList.some(a => a.toLowerCase() === cmdObj.cmd.toLowerCase());
    const favs = Eng().getFavoritesSet();
    const isFav = favs.has(cmdObj.cmd.toLowerCase());

    const card = document.createElement('div');
    card.className = `sc-cmd-card${isActive ? ' is-active' : ''}`;
    card.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:4px;">
        <strong style="font-family:ui-monospace,Menlo,monospace;font-size:12px;color:#0f172a;">${cmdObj.cmd}</strong>
        <div style="display:flex;gap:4px;align-items:center;">
          <button type="button" class="sc-pop-btn" data-act="fav" title="Toggle Favorite" style="padding:1px 5px;">${isFav ? '★' : '☆'}</button>
          <button type="button" class="sc-pop-btn" data-act="toggle" style="padding:1px 7px;background:${isActive ? '#dc2626;color:#fff;border-color:#dc2626;' : '#4f46e5;color:#fff;border-color:#4f46e5;'}">${isActive ? 'Remove' : '+ Add'}</button>
        </div>
      </div>
      <div style="font-size:10.5px;color:#475569;line-height:1.35;">${cmdObj.shortDesc}</div>
      <div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:auto;">
        <span class="sc-badge ${cmdObj.priority === 'core' ? 'core' : ''}">${cmdObj.priority}</span>
        ${cmdObj.visualParams?.webglPreset ? `<span class="sc-badge">${cmdObj.visualParams.webglPreset}</span>` : ''}
      </div>
    `;
    card.title = `Prompt Expansion: ${cmdObj.promptExpansion}`;
    card.querySelector('[data-act="fav"]').onclick = () => {
      Eng().toggleFavorite(cmdObj.cmd);
      refreshStudioViews();
    };
    card.querySelector('[data-act="toggle"]').onclick = () => {
      if (isActive) removeCommandFromText(cmdObj.cmd);
      else insertCommandAtEndOrCursor(cmdObj.cmd);
    };
    return card;
  }

  function refreshStudioViews() {
    renderStudioCenter();
    renderCompiledOutputDock();
  }

  function openStudioModal(initialTab = 'advisor') {
    mountStudioModal();
    uiState.activeTab = initialTab;
    $('slashStudioBackdrop').classList.remove('hidden');
    switchStudioTab(initialTab);
    runSmartAdvisorHybrid();
  }

  function closeStudioModal() {
    $('slashStudioBackdrop')?.classList.add('hidden');
  }

  function expandPromptForGeneration(rawText) {
    if (!Eng()) return { compiledPrompt: rawText, rawText, technicalMeta: null };
    const active = Eng().extractSlashCommands(rawText);
    if (!active.length && !uiState.acceptedAdditions.length) {
      return { compiledPrompt: rawText, rawText, technicalMeta: null };
    }
    return Eng().compileFinalPrompt(rawText, {
      rawMode: false,
      acceptedAdditions: uiState.acceptedAdditions
    });
  }

  function init() {
    if (!Eng()) return;
    const promptEl = getHostPromptEl();
    if (promptEl) bindInputSlashHooks(promptEl);
    if ($('openSlashStudioBtn')) {
      $('openSlashStudioBtn').onclick = () => openStudioModal('advisor');
    }
    document.addEventListener('click', e => {
      if (uiState.activeChipPopover && !uiState.activeChipPopover.contains(e.target) && !e.target.closest('.sc-chip')) {
        closeChipPopover();
      }
    });
    refreshComposerSlashBar();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    setTimeout(init, 0);
  }

  root.SlashCommandUI = {
    openStudioModal,
    closeStudioModal,
    refreshComposerSlashBar,
    expandPromptForGeneration,
    insertCommand: insertCommandAtEndOrCursor
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
