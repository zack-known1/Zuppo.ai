// Zuppo Native 3D Cartoon Studio Engine
(function () {
    'use strict';

    const HOST_ID = 'zuppo-native-3d-studio';
    const prevHost = document.getElementById(HOST_ID);
    if (prevHost) prevHost.remove();

    function escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    // =========================================================================
    // 1. STORY CHARACTER PROFILES
    // =========================================================================
    const CHARACTERS = Object.freeze(__CHARACTERS_JSON__);
    const CHARACTERS_LIST = Object.freeze(__CHARACTERS_LIST_JSON__);
    const STAGE2_MODULE_JS = __STAGE2_MODULE_JS_JSON__;
    const RENDER_SCENE_BODY = __RENDER_SCENE_BODY_JSON__;
    const HORROR_3D_PBR_SRC = __HORROR_3D_PBR_ENGINE_JSON__;
    const CARTOON_3D_ENGINE_SRC = __CARTOON_3D_ENGINE_JSON__;
    const CARTOON_3D_CHARS_SRC = __CARTOON_3D_CHARS_JSON__;
    const CARTOON_3D_ENVS_SRC = __CARTOON_3D_ENVS_JSON__;
    const CARTOON_3D_CAMERA_SRC = __CARTOON_3D_CAMERA_JSON__;
    const CARTOON_3D_SCENE_SRC = __CARTOON_3D_SCENE_JSON__;
    const METRO_CARTOON_SRC = __METRO_CARTOON_ENGINE_JSON__;

    function loadHorror3DPBREngine() {
        if (typeof HORROR_3D_PBR_SRC !== 'string' || HORROR_3D_PBR_SRC.length < 40) return null;
        try {
            const m = { exports: {} };
            const fn = new Function('module', 'exports', HORROR_3D_PBR_SRC);
            fn(m, m.exports);
            return m.exports || (typeof globalThis !== 'undefined' ? globalThis.Horror3DPBR : null);
        } catch (e) {
            return null;
        }
    }
    const HORROR_3D_PBR = loadHorror3DPBREngine();

    // =========================================================================
    // 2. INSHOT NON-LINEAR CLIPS (PER-CLIP SPEED, SRC TRIM & ZOOM)
    // =========================================================================
    const SCENE_TEMPLATES = Object.freeze(__SCENE_TEMPLATES_JSON__);

    const DEFAULT_CLIPS = __DEFAULT_CLIPS_JSON__;

    const DEFAULT_SUBTITLE_BEATS = __DEFAULT_BEATS_JSON__;

    const STORY = {
        id: __STORY_ID_JSON__,
        title: __STORY_TITLE_JSON__,
        mode: __MODE_JSON__ || 'new',
        handle: __STORY_HANDLE_JSON__,
        fps: __STORY_FPS_JSON__ || 30,
        clips: JSON.parse(JSON.stringify(DEFAULT_CLIPS)),
        beats: JSON.parse(JSON.stringify(DEFAULT_SUBTITLE_BEATS)),
        ttsSegments: __TTS_SEGMENTS_JSON__,
        sfx: __STORY_SFX_JSON__,
        musicMood: __STORY_MUSIC_MOOD_JSON__ || 'mystery',
        blueprint: __BLUEPRINT_JSON__,
        validationReport: __VALIDATION_REPORT_JSON__
    };

    const FORMAT_PRESETS = Object.freeze({
        '9:16': { label: '9:16 (Reels / Shorts)', vW: 360, vH: 640, pW: 720, pH: 1280, hd720W: 720, hd720H: 1280, hdW: 1080, hdH: 1920, uhdW: 2160, uhdH: 3840 },
        '16:9': { label: '16:9 (YouTube Wide)',   vW: 640, vH: 360, pW: 1280, pH: 720, hd720W: 1280, hd720H: 720, hdW: 1920, hdH: 1080, uhdW: 3840, uhdH: 2160 },
        '1:1':  { label: '1:1 (Square)',          vW: 480, vH: 480, pW: 960, pH: 960, hd720W: 720, hd720H: 720,  hdW: 1080, hdH: 1080, uhdW: 2160, uhdH: 2160 },
        '4:5':  { label: '4:5 (Feed Portrait)',   vW: 400, vH: 500, pW: 800, pH: 1000, hd720W: 720, hd720H: 900, hdW: 1080, hdH: 1350, uhdW: 2160, uhdH: 2700 }
    });

    const QUALITY_PRESETS = Object.freeze({
        '720p':  { bitrate: 5_000_000,  label: '720p HD' },
        '1080p': { bitrate: 10_000_000, label: '1080p Full HD' },
        '4k':    { bitrate: 24_000_000, label: '4K Ultra HD' }
    });

    // =========================================================================
    // 3. STUDIO STATE & PER-CLIP DURATION MATH
    // =========================================================================
    const studioState = {
        activeTab: 'video',          // 'video' | 'audio' | 'subtitles'
        aspectRatio: __DEFAULT_ASPECT_JSON__ || '9:16',
        selectedClipUid: (STORY.clips[0] && STORY.clips[0].uid) || 'c_1',
        timelineZoomPx: 46,          // Pixels per second on InShot timeline
        audioEnabled: true,
        sfxEnabled: true,
        sfxVolume: 100,              // 0% to 200%
        musicEnabled: true,
        musicMood: STORY.musicMood || 'mystery', // 'mystery' | 'comedy' | 'emotional' | 'horror' | 'action' | 'none'
        musicVolume: 50,             // 0% to 150%
        audioVolume: 100,            // 0% to 200%
        audioOffset: 0.0,            // -5.0s to +5.0s
        audioTrimStart: 0.0,         // 0.0s to 15.0s
        lang: __DEFAULT_LANG_JSON__, // 'hinglish' | 'hindi' | 'english'
        subtitleStyle: 'classicGold',
        subtitleYPercent: 83.0,      // Subtitle safe zone y = 492..575 on 640px height
        subtitleFontSize: 20,        // Balanced size inside safe pill margins
        subtitleBgPill: false,
        subtitleEnabled: __SUBTITLE_ENABLED_JSON__,
        isFloatingPanel: false
    };

    function getCurrentFormat() {
        return FORMAT_PRESETS[studioState.aspectRatio] || FORMAT_PRESETS['9:16'];
    }

    function isHardware4KSupported() {
        try {
            const c = document.createElement('canvas');
            const gl = c.getContext('webgl2');
            if (!gl) return false;
            const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 0;
            return maxTex >= 3840;
        } catch (e) { return false; }
    }

    function getQualityConfig(qKey) {
        const fmt = getCurrentFormat();
        if (qKey === '720p') {
            return { width: fmt.hd720W, height: fmt.hd720H, bitrate: QUALITY_PRESETS['720p'].bitrate, label: QUALITY_PRESETS['720p'].label, actualQuality: '720p' };
        }
        const is4k = qKey === '4k';
        return {
            width: is4k ? fmt.uhdW : fmt.hdW,
            height: is4k ? fmt.uhdH : fmt.hdH,
            bitrate: QUALITY_PRESETS[is4k ? '4k' : '1080p'].bitrate,
            label: QUALITY_PRESETS[is4k ? '4k' : '1080p'].label,
            actualQuality: is4k ? '4k' : '1080p'
        };
    }

    const MAX_TOTAL_DURATION = 600.0;
    const MASTER_FPS = Math.max(12, Math.min(60, Number(STORY.fps) || 30));
    let uidCounter = 300;
    const nextUid = prefix => `${prefix}_${++uidCounter}`;
    const roundTenth = v => Math.max(0, Math.round(v * 10) / 10);
    const snapToFrame = sec => Math.round(Math.max(0, sec) * MASTER_FPS) / MASTER_FPS;

    function getClipPlayDuration(clip) {
        const spd = Math.max(0.25, clip.speed || 1.0);
        const raw = Math.max(0.25, (clip.srcDuration || 1.0) / spd);
        return Math.max(1 / MASTER_FPS, snapToFrame(raw));
    }

    function getMasterTimeline() {
        const entries = [];
        let cursor = 0;
        for (let i = 0; i < STORY.clips.length; i++) {
            const c = STORY.clips[i];
            let pDur = getClipPlayDuration(c);
            if (cursor + pDur > MAX_TOTAL_DURATION) {
                pDur = Math.max(0, snapToFrame(MAX_TOTAL_DURATION - cursor));
            }
            if (pDur <= 0 && entries.length > 0) break;
            const start = snapToFrame(cursor);
            const end = snapToFrame(cursor + pDur);
            entries.push({ clip: c, index: i, start, end, playDur: pDur });
            cursor = end;
            if (cursor >= MAX_TOTAL_DURATION) break;
        }
        return { entries, totalDur: Math.min(MAX_TOTAL_DURATION, Math.max(0.5, cursor)) };
    }

    function getTotalVideoDuration() {
        return getMasterTimeline().totalDur;
    }

    function getSelectedClip() {
        return STORY.clips.find(c => c.uid === studioState.selectedClipUid) || STORY.clips[0];
    }

    function getClipAtVideoTime(t) {
        const tl = getMasterTimeline();
        const entries = tl.entries;
        for (let i = 0; i < entries.length; i++) {
            const e = entries[i];
            if (t >= e.start && t < e.end) {
                return {
                    clip: e.clip,
                    prevClip: i > 0 ? entries[i - 1].clip : null,
                    prevEndSrc: i > 0 ? (entries[i - 1].clip.srcStart + entries[i - 1].clip.srcDuration) : 0,
                    index: e.index,
                    clipStart: e.start,
                    clipEnd: e.end,
                    offsetInPlay: t - e.start
                };
            }
        }
        const last = entries[entries.length - 1];
        return {
            clip: last.clip,
            prevClip: entries.length > 1 ? entries[entries.length - 2].clip : null,
            prevEndSrc: 0,
            index: last.index,
            clipStart: last.start,
            clipEnd: last.end,
            offsetInPlay: last.playDur
        };
    }

    function formatClock(sec) {
        const s = Math.max(0, Math.floor(sec));
        const m = Math.floor(s / 60);
        const rem = (s % 60).toString().padStart(2, '0');
        return `${m}:${rem}`;
    }

    function stripSubMd(s) {
        return String(s || '')
            .replace(/(^|\n)\s{0,3}(?:#{1,6}|>+)\s*/g, '$1')
            .replace(/(\*{1,3}|_{1,3}|`{1,3}|~~)/g, '')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function getBeatText(beat) {
        if (beat.customText !== undefined) return stripSubMd(beat.customText);
        if (studioState.lang === 'hindi') return stripSubMd(beat.hindi || beat.hinglish || beat.english || '');
        if (studioState.lang === 'english') return stripSubMd(beat.english || beat.hinglish || beat.hindi || '');
        return stripSubMd(beat.hinglish || beat.hindi || beat.english || '');
    }

    function generateSRTString() {
        const toSrtTime = sec => {
            const clamped = Math.max(0, sec);
            const h = Math.floor(clamped / 3600).toString().padStart(2, '0');
            const m = Math.floor((clamped % 3600) / 60).toString().padStart(2, '0');
            const s = Math.floor(clamped % 60).toString().padStart(2, '0');
            const ms = Math.round((clamped - Math.floor(clamped)) * 1000).toString().padStart(3, '0');
            return `${h}:${m}:${s},${ms}`;
        };
        return STORY.beats.map((b, i) =>
            `${i + 1}\n${toSrtTime(b.start)} --> ${toSrtTime(b.end)}\n${getBeatText(b)}\n`
        ).join('\n');
    }

    // =========================================================================
    // 4. SHADOW DOM PLAYER UI & INSHOT-STYLE MULTI-TRACK EDITOR PANEL
    // =========================================================================
    const host = document.createElement('div');
    host.id = HOST_ID;
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });

    const sceneTypeOptionsHTML = Object.entries(SCENE_TEMPLATES)
        .map(([k, v]) => `<option value="${escapeHtml(k)}">${escapeHtml(v.label)}</option>`)
        .join('');

    const safeTitleHtml = escapeHtml(STORY.title);
    const safeHandleHtml = escapeHtml(STORY.handle);
    const langSelHtml = `
        <option value="english" ${studioState.lang === 'english' ? 'selected' : ''}>English</option>
        <option value="hinglish" ${studioState.lang === 'hinglish' ? 'selected' : ''}>Hinglish (Roman)</option>
        <option value="hindi" ${studioState.lang === 'hindi' ? 'selected' : ''}>Hindi (Devanagari)</option>
    `;
    const clipCharOptionsHTML = `<option value="">Scene Default Cast</option>` +
        Object.entries(CHARACTERS || {}).map(([ck, cv]) => `<option value="${escapeHtml(ck)}">${escapeHtml((cv && cv.name) || ck)}</option>`).join('');

    const aspectSelHtml = Object.entries(FORMAT_PRESETS)
        .map(([k, v]) => `<option value="${k}" ${studioState.aspectRatio === k ? 'selected' : ''}>${escapeHtml(v.label)}</option>`)
        .join('');

    shadow.innerHTML = `
        <style>
            * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans Devanagari", sans-serif; }
            .ad-backdrop { position: fixed; inset: 0; background: #06090f; display: flex; align-items: stretch; justify-content: space-between; padding: 0; z-index: 2147483646; overflow: hidden; }
            .preview-stage-wrap { flex: 1; min-width: 0; height: 100vh; display: flex; align-items: center; justify-content: center; padding: 12px; overflow: hidden; }
            .ad-card { position: relative; height: min(92vh, 640px); width: auto; max-width: 96%; aspect-ratio: 9 / 16; background: #0f172a; border: 1px solid rgba(255,255,255,0.22); border-radius: 18px; overflow: hidden; box-shadow: 0 24px 60px rgba(0,0,0,0.88); color: #f8fafc; user-select: none; flex-shrink: 0; }
            .ad-card.is-wide { height: auto; width: min(94%, 620px); max-height: 86vh; }
            .ad-card.is-square { height: min(86vh, 500px); width: auto; max-width: 94%; }
            .ad-card.drag-over { outline: 3px dashed #22c55e; outline-offset: -6px; }
            canvas#previewCanvas { width: 100%; height: 100%; display: block; cursor: pointer; }
            .hover-hud { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: flex-end; opacity: 0; pointer-events: none; transition: opacity 0.2s ease; z-index: 4; }
            .ad-card:hover .hover-hud, .ad-card.is-paused .hover-hud { opacity: 1; }
            .ad-card.is-ended .hover-hud { opacity: 0 !important; pointer-events: none !important; }
            .ctrl-btn { background: rgba(15,23,42,0.92); border: 1px solid rgba(255,255,255,0.22); color: #f8fafc; font-size: 10px; font-weight: 700; padding: 4px 6px; border-radius: 7px; cursor: pointer; white-space: nowrap; flex-shrink: 0; }
            .ctrl-btn:hover { background: rgba(30,41,59,0.98); }
            .hud-bottom { background: linear-gradient(0deg, rgba(9,13,22,0.92) 0%, rgba(9,13,22,0.45) 65%, rgba(9,13,22,0) 100%); padding: 16px 10px 10px; display: flex; flex-direction: column; gap: 6px; pointer-events: auto; }
            .meta-row { display: flex; align-items: center; justify-content: space-between; gap: 5px; min-width: 0; }
            .ad-title { flex: 1 1 0; min-width: 0; font-size: 11px; font-weight: 700; color: #f8fafc; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .hud-right-btns { display: flex; align-items: center; gap: 3px; flex-shrink: 0; }
            .timer-pill { flex-shrink: 0; font-size: 10px; font-weight: 700; color: #cbd5e1; font-variant-numeric: tabular-nums; }
            .timeline-hit { width: 100%; padding: 5px 0; cursor: pointer; }
            .progress-track { width: 100%; height: 4px; background: rgba(255,255,255,0.25); border-radius: 99px; overflow: hidden; }
            .timeline-hit:hover .progress-track { height: 7px; }
            .progress-fill { height: 100%; width: 0%; background: linear-gradient(90deg, #22c55e, #facc15); border-radius: 99px; }
            .center-status { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); background: rgba(15,23,42,0.88); border: 1px solid rgba(255,255,255,0.25); color: #fff; font-size: 14px; font-weight: 800; padding: 10px 18px; border-radius: 99px; opacity: 0; pointer-events: none; z-index: 3; }
            .ad-card.is-paused:not(.is-ended) .center-status { opacity: 1; }

            /* RESIZABLE DOCKED RIGHT-SIDE INSHOT EDITOR BAR */
            .drawer-resizer { width: 6px; height: 100vh; cursor: col-resize; background: rgba(148,163,184,0.14); flex-shrink: 0; display: none; transition: background 0.15s ease; }
            .drawer-resizer:hover, .drawer-resizer.dragging { background: #38bdf8; }
            .drawer-resizer.is-open { display: block; }
            .studio-drawer { width: min(420px, 46vw); min-width: 280px; max-width: 78vw; height: 100vh; flex-shrink: 0; background: #0c101d; border-left: 1px solid rgba(74,222,128,0.35); display: none; flex-direction: column; overflow: hidden; color: #f8fafc; }
            .studio-drawer.is-open { display: flex; }
            .studio-drawer.is-floating { position: fixed; top: 24px; right: 20px; width: min(440px, 92vw); max-height: 90vh; height: auto; border: 1px solid rgba(74,222,128,0.45); border-radius: 14px; box-shadow: 0 22px 60px rgba(0,0,0,0.92); z-index: 2147483647; }
            .studio-drawer.is-floating .drawer-hdr { cursor: grab; }
            .studio-drawer.is-floating .drawer-hdr:active { cursor: grabbing; }
            @media (max-width: 820px) {
                .drawer-resizer { display: none !important; }
                .studio-drawer { position: fixed; inset: 0 0 0 auto; width: min(410px, 95vw); z-index: 2147483647; box-shadow: -14px 0 44px rgba(0,0,0,0.85); }
            }
            .drawer-hdr { display: flex; align-items: center; justify-content: space-between; font-size: 12px; font-weight: 800; color: #4ade80; background: #13192b; border-bottom: 1px solid rgba(255,255,255,0.14); padding: 10px 12px; user-select: none; min-width: 0; gap: 6px; }
            .hdr-meta { font-size: 10px; color: #fbbf24; background: rgba(251,191,36,0.14); border: 1px solid rgba(251,191,36,0.35); padding: 2px 7px; border-radius: 99px; margin-left: 6px; }
            .drawer-close { background: rgba(30,41,59,0.9); border: 1px solid rgba(255,255,255,0.18); color: #cbd5e1; width: 24px; height: 24px; border-radius: 6px; font-size: 12px; cursor: pointer; flex-shrink: 0; }
            .drawer-close:hover { background: #ef4444; color: #fff; }

            .col-tabs { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); background: #070a12; border-bottom: 1px solid rgba(255,255,255,0.14); padding: 4px; gap: 3px; flex-shrink: 0; min-width: 0; }
            .tab-btn { min-width: 0; background: transparent; border: 1px solid transparent; color: #94a3b8; font-size: 10px; font-weight: 800; padding: 6px 3px; border-radius: 8px; cursor: pointer; transition: all 0.15s ease; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-align: center; }
            .tab-btn:hover { background: rgba(30,41,59,0.65); color: #f8fafc; }
            .tab-btn.active { background: #1e293b; border-color: #38bdf8; color: #38bdf8; }

            .tab-pane { display: none; padding: 10px 12px; flex-direction: column; gap: 9px; overflow-y: auto; flex: 1; min-height: 0; }
            .tab-pane.active { display: flex; }

            .inshot-box { background: #070a12; border: 1px solid rgba(255,255,255,0.16); border-radius: 11px; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
            .inshot-top-bar { display: flex; align-items: center; justify-content: space-between; font-size: 10px; font-weight: 800; color: #cbd5e1; }
            .inshot-time-readout { font-family: monospace; font-size: 11px; color: #facc15; background: #13192b; padding: 2px 7px; border-radius: 5px; border: 1px solid rgba(250,204,21,0.35); }
            .inshot-scroll { position: relative; width: 100%; overflow-x: auto; overflow-y: hidden; background: #0b0f1a; border: 1px solid rgba(255,255,255,0.12); border-radius: 8px; padding-bottom: 6px; cursor: pointer; }
            .inshot-canvas-tracks { position: relative; min-width: 100%; height: 146px; }

            .inshot-ruler { position: relative; height: 20px; background: #13192b; border-bottom: 1px solid rgba(255,255,255,0.12); }
            .ruler-tick { position: absolute; top: 0; bottom: 0; border-left: 1px solid rgba(148,163,184,0.4); font-size: 8.5px; color: #94a3b8; padding-left: 3px; line-height: 18px; pointer-events: none; }

            .track-video { position: relative; height: 52px; margin-top: 5px; }
            .v-clip-block { position: absolute; top: 0; height: 50px; border-radius: 7px; border: 2px solid rgba(255,255,255,0.22); overflow: hidden; display: flex; flex-direction: column; justify-content: space-between; padding: 4px 12px; cursor: pointer; transition: border-color 0.12s ease; }
            .v-clip-block.selected { border-color: #ffffff; box-shadow: 0 0 0 2px #facc15; z-index: 3; }
            .v-clip-title { font-size: 9.5px; font-weight: 800; color: #ffffff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; text-shadow: 0 1px 2px rgba(0,0,0,0.8); }
            .v-clip-badges { display: flex; align-items: center; justify-content: space-between; gap: 3px; }
            .spd-tag { font-size: 8.5px; font-weight: 900; padding: 1px 4px; border-radius: 4px; background: rgba(9,13,22,0.82); color: #e2e8f0; }
            .spd-tag.fast { background: #dc2626; color: #ffffff; }
            .spd-tag.slow { background: #0284c7; color: #ffffff; }
            .dur-tag { font-size: 8.5px; font-weight: 700; color: rgba(255,255,255,0.92); }

            .trim-handle { position: absolute; top: 0; bottom: 0; width: 10px; background: #ffffff; color: #090d16; display: none; align-items: center; justify-content: center; font-size: 8px; font-weight: 900; cursor: ew-resize; z-index: 4; }
            .v-clip-block.selected .trim-handle { display: flex; }
            .trim-handle.left { left: 0; border-radius: 4px 0 0 4px; }
            .trim-handle.right { right: 0; border-radius: 0 4px 4px 0; }

            .track-audio { position: relative; height: 30px; margin-top: 5px; background: rgba(30,41,59,0.55); border-radius: 5px; overflow: hidden; }
            canvas#waveCanvas { width: 100%; height: 100%; display: block; pointer-events: none; }

            .track-subs { position: relative; height: 22px; margin-top: 4px; }
            .sub-pill-block { position: absolute; top: 0; height: 20px; background: rgba(234,179,8,0.28); border: 1px solid #facc15; color: #fef08a; font-size: 8.5px; font-weight: 700; padding: 0 5px; line-height: 18px; border-radius: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

            .inshot-playhead { position: absolute; top: 0; bottom: 0; width: 2px; background: #ffffff; box-shadow: 0 0 6px rgba(255,255,255,0.9); pointer-events: none; z-index: 6; }
            .inshot-playhead::before { content: ""; position: absolute; top: 0; left: -4px; width: 10px; height: 10px; background: #ef4444; border: 1.5px solid #fff; border-radius: 2px; }

            .inshot-toolbar { display: grid; grid-template-columns: repeat(5, 1fr); gap: 5px; }
            .tool-tile { background: #161e31; border: 1px solid rgba(255,255,255,0.16); color: #f8fafc; border-radius: 8px; padding: 6px 4px; display: flex; flex-direction: column; align-items: center; gap: 2px; cursor: pointer; font-size: 9.5px; font-weight: 800; }
            .tool-tile:hover { background: #1e293b; border-color: #38bdf8; }
            .tool-tile.danger:hover { border-color: #ef4444; color: #fca5a5; }
            .tool-icon { font-size: 13px; }

            .section-card { background: rgba(30,41,59,0.68); border: 1px solid rgba(255,255,255,0.14); border-radius: 10px; padding: 9px; display: flex; flex-direction: column; gap: 7px; }
            .card-title { font-size: 10px; font-weight: 800; color: #fbbf24; text-transform: uppercase; display: flex; align-items: center; justify-content: space-between; }
            .ctrl-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; }
            .field { display: flex; flex-direction: column; gap: 3px; }
            .field.full { grid-column: 1 / -1; }
            .field label { font-size: 9.5px; font-weight: 700; color: #cbd5e1; text-transform: uppercase; display: flex; justify-content: space-between; }
            .field select, .field input[type="range"] { width: 100%; background: #0f172a; border: 1px solid rgba(255,255,255,0.2); color: #f8fafc; font-size: 11px; font-weight: 600; padding: 5px 6px; border-radius: 7px; }

            .pill-bar { display: flex; gap: 4px; flex-wrap: wrap; }
            .spd-pill { flex: 1; background: #0f172a; border: 1px solid rgba(255,255,255,0.18); color: #cbd5e1; font-size: 10px; font-weight: 800; padding: 5px 4px; border-radius: 6px; cursor: pointer; text-align: center; }
            .spd-pill:hover { background: #1e293b; }
            .spd-pill.active { background: #2563eb; border-color: #60a5fa; color: #fff; }

            .btn-row { display: flex; gap: 6px; flex-wrap: wrap; }
            .mini-btn { flex: 1; background: #2563eb; border: none; color: #fff; font-size: 10.5px; font-weight: 800; padding: 7px 8px; border-radius: 7px; cursor: pointer; white-space: nowrap; }
            .mini-btn:hover { filter: brightness(1.1); }
            .mini-btn.sec { background: #15803d; }
            .mini-btn.warn { background: #d97706; color: #090d16; }
            .mini-btn.danger { background: #991b1b; }
            .sm-btn { background: #334155; border: none; color: #fff; font-size: 9.5px; font-weight: 800; padding: 3px 6px; border-radius: 4px; cursor: pointer; }
            .sm-btn.del { background: #991b1b; }

            .toggle-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
            .chk-label { display: flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 700; color: #e2e8f0; cursor: pointer; }

            .sub-lines-list { display: flex; flex-direction: column; gap: 7px; }
            .sub-row { background: #0f172a; border: 1px solid rgba(255,255,255,0.16); border-radius: 8px; padding: 7px; display: flex; flex-direction: column; gap: 5px; }
            .sub-row.is-current { border-color: #22c55e; background: rgba(20,83,45,0.32); }
            .sub-row-top { display: flex; align-items: center; justify-content: space-between; gap: 4px; flex-wrap: wrap; }
            .row-left-grp { display: flex; align-items: center; gap: 4px; }
            .row-idx { font-size: 10px; font-weight: 800; color: #38bdf8; }
            .seek-line-btn { background: #1e293b; border: 1px solid rgba(56,189,248,0.45); color: #38bdf8; font-size: 9.5px; font-weight: 800; padding: 2px 6px; border-radius: 5px; cursor: pointer; }
            .shift-grp { display: flex; align-items: center; gap: 2px; background: #1e293b; padding: 2px 4px; border-radius: 5px; }
            .time-inputs { display: flex; align-items: center; gap: 3px; font-size: 9.5px; color: #94a3b8; }
            .time-num { width: 44px; background: #090d16; border: 1px solid rgba(255,255,255,0.2); color: #facc15; font-size: 10px; font-weight: 700; padding: 2px 3px; border-radius: 4px; text-align: center; }
            .sub-line-txt { width: 100%; background: #1e293b; border: 1px solid rgba(255,255,255,0.18); color: #f8fafc; font-size: 11px; font-weight: 600; padding: 5px 7px; border-radius: 6px; resize: none; line-height: 1.3; }
            .sub-line-txt:focus { outline: none; border-color: #4ade80; }

            .sub-style-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 5px; }
            .sub-style-card { background: #0f172a; border: 1.5px solid rgba(255,255,255,0.16); border-radius: 8px; padding: 6px 7px; cursor: pointer; display: flex; flex-direction: column; gap: 3px; text-align: left; transition: all 0.14s ease; }
            .sub-style-card:hover { border-color: rgba(56,189,248,0.6); }
            .sub-style-card.active { border-color: #38bdf8; background: rgba(14,116,144,0.22); box-shadow: 0 0 0 1px rgba(56,189,248,0.4); }
            .sub-style-preview { font-size: 10.5px; font-weight: 900; padding: 3px 6px; border-radius: 5px; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .sub-style-name { font-size: 9.5px; font-weight: 700; color: #cbd5e1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .end-screen { position: absolute; inset: 0; background: rgba(9,13,22,0.52); backdrop-filter: blur(4px); display: none; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 20px; gap: 10px; z-index: 6; }
            .ad-card.is-ended .end-screen { display: flex; }
            .end-close-x { position: absolute; top: 12px; right: 12px; background: rgba(15,23,42,0.92); border: 1px solid rgba(255,255,255,0.28); color: #f8fafc; width: 32px; height: 32px; border-radius: 50%; font-size: 14px; font-weight: 800; cursor: pointer; display: grid; place-items: center; }
            .end-close-x:hover { background: #ef4444; border-color: #ef4444; }
            .replay-btn { background: linear-gradient(135deg, #2563eb, #1d4ed8); border: 1px solid rgba(255,255,255,0.2); color: #fff; font-size: 13px; font-weight: 800; padding: 10px 22px; border-radius: 99px; cursor: pointer; box-shadow: 0 8px 24px rgba(37,99,235,0.45); }
            .drawer-actions { display: flex; align-items: center; gap: 5px; }
            .drawer-mini-btn { background: rgba(30,41,59,0.9); border: 1px solid rgba(255,255,255,0.18); color: #f8fafc; height: 24px; padding: 0 7px; border-radius: 6px; font-size: 11px; font-weight: 700; cursor: pointer; }
            .drawer-mini-btn:hover { border-color: #38bdf8; }
        </style>
        <div class="ad-backdrop" id="adBackdrop">
            <div class="preview-stage-wrap">
              <div class="ad-card" id="adCard">
                <canvas id="previewCanvas"></canvas>
                <input type="file" id="audioFileInput" accept="audio/*,video/*" style="display:none" />
                <div class="center-status">⏸ Paused</div>
                <div class="hover-hud">
                    <div class="hud-bottom">
                        <div class="meta-row">
                            <div class="ad-title">${safeTitleHtml}</div>
                            <div class="hud-right-btns">
                                <span class="timer-pill" id="timerPill">0:00 / 0:17</span>
                                <button class="ctrl-btn" id="hudEditBtn" title="Open Video Editor">✂</button>
                                <button class="ctrl-btn" id="pauseBtn" title="Play / Pause">⏸</button>
                                <button class="ctrl-btn" id="muteBtn" title="Mute / Unmute">🔊</button>
                            </div>
                        </div>
                        <div class="timeline-hit" id="timelineHit">
                            <div class="progress-track"><div class="progress-fill" id="progressFill"></div></div>
                        </div>
                    </div>
                </div>
                <div class="end-screen">
                    <button class="end-close-x" id="endCloseBtn" title="Close overlay">✕</button>
                    <button class="replay-btn" id="replayBtn">↻ Replay</button>
                </div>
              </div>
            </div>

            <div class="drawer-resizer" id="drawerResizer" title="Drag left/right to resize editor width"></div>
            <div class="studio-drawer" id="studioDrawer">
                <div class="drawer-hdr" id="drawerDragHeader">
                    <div>
                        <span>✂ Editor</span>
                        <span class="hdr-meta" id="hdrDurationPill">17.5s</span>
                    </div>
                    <div class="drawer-actions">
                        <button class="drawer-mini-btn" id="drawerPlayPauseBtn" title="Play / Pause">▶/⏸</button>
                        <button class="drawer-mini-btn" id="drawerReplayBtn" title="Replay">↻</button>
                        <button class="drawer-mini-btn" id="toggleFloatPanelBtn" title="Float / Dock Editor Panel">✥</button>
                        <button class="drawer-close" id="drawerCloseBtn" title="Hide editor sidebar">✕</button>
                    </div>
                </div>

                <div class="col-tabs">
                    <button class="tab-btn active" data-tab="video">🎬 Video Edit</button>
                    <button class="tab-btn" data-tab="audio">🔊 Audio</button>
                    <button class="tab-btn" data-tab="subtitles">💬 Subtitles</button>
                </div>

                <div class="tab-pane active" id="pane_video">
                    <div class="inshot-box">
                        <div class="inshot-top-bar">
                            <span>Timeline (Click to Scrub / Drag Handles)</span>
                            <div style="display:flex; align-items:center; gap:4px;">
                                <button class="sm-btn" id="tlZoomOutBtn" title="Zoom Out">-</button>
                                <button class="sm-btn" id="tlZoomInBtn" title="Zoom In">+</button>
                                <span class="inshot-time-readout" id="inshotPlayheadTime">00:00.0</span>
                            </div>
                        </div>
                        <div class="inshot-scroll" id="inshotScroll">
                            <div class="inshot-canvas-tracks" id="inshotTracksInner">
                                <div class="inshot-ruler" id="inshotRuler"></div>
                                <div class="track-video" id="inshotVideoTrack"></div>
                                <div class="track-audio" id="inshotAudioTrack">
                                    <canvas id="waveCanvas"></canvas>
                                </div>
                                <div class="track-subs" id="inshotSubsTrack"></div>
                                <div class="inshot-playhead" id="inshotPlayhead" style="left:0px;"></div>
                            </div>
                        </div>
                    </div>

                    <div class="inshot-toolbar">
                        <button class="tool-tile" id="toolSplitBtn" title="Split selected clip at playhead">
                            <span class="tool-icon">✂</span>
                            <span>Split</span>
                        </button>
                        <button class="tool-tile" id="toolDupBtn" title="Duplicate selected clip">
                            <span class="tool-icon">📋</span>
                            <span>Duplicate</span>
                        </button>
                        <button class="tool-tile" id="toolMoveLeftBtn" title="Move clip earlier">
                            <span class="tool-icon">⬅</span>
                            <span>Move L</span>
                        </button>
                        <button class="tool-tile" id="toolMoveRightBtn" title="Move clip later">
                            <span class="tool-icon">➡</span>
                            <span>Move R</span>
                        </button>
                        <button class="tool-tile danger" id="toolDeleteBtn" title="Delete selected clip">
                            <span class="tool-icon">🗑</span>
                            <span>Delete</span>
                        </button>
                    </div>

                    <div class="section-card">
                        <div class="card-title">
                            <span id="selClipHeaderLbl">Clip #1 Inspector</span>
                            <span id="selClipSpdVal" style="color:#38bdf8;">1.00x (Normal)</span>
                        </div>
                        <div class="ctrl-grid">
                            <div class="field">
                                <label>Clip Label</label>
                                <input type="text" id="clipTitleInput" style="background:#0f172a; border:1px solid rgba(255,255,255,0.2); color:#f8fafc; font-size:11px; padding:5px 7px; border-radius:7px;" />
                            </div>
                            <div class="field">
                                <label>Scene Visual</label>
                                <select id="clipSceneTypeSel">${sceneTypeOptionsHTML}</select>
                            </div>
                            <div class="field full">
                                <label>Character Swap (This Clip)</label>
                                <select id="clipCharOverrideSel">${clipCharOptionsHTML}</select>
                            </div>
                            <div class="field">
                                <label>Duration <span id="clipDurLbl">4.0s</span></label>
                                <input type="range" id="clipDurRange" min="0.5" max="15.0" step="0.1" value="4.0" />
                            </div>
                            <div class="field">
                                <label>Camera Zoom <span id="clipZoomLbl">1.00x</span></label>
                                <input type="range" id="clipZoomRange" min="1.0" max="1.45" step="0.05" value="1.0" />
                            </div>
                        </div>
                        <div class="field">
                            <label>Speed <span style="color:#94a3b8;">0.5x – 2.0x</span></label>
                            <input type="range" id="clipSpeedRange" min="0.5" max="2.0" step="0.05" value="1.0" />
                        </div>
                        <div class="pill-bar" id="clipSpeedPresets">
                            <button class="spd-pill" data-spd="0.5">0.5x</button>
                            <button class="spd-pill" data-spd="0.75">0.75x</button>
                            <button class="spd-pill active" data-spd="1.0">1.0x</button>
                            <button class="spd-pill" data-spd="1.25">1.25x</button>
                            <button class="spd-pill" data-spd="1.5">1.5x</button>
                            <button class="spd-pill" data-spd="2.0">2.0x</button>
                        </div>
                        <div class="btn-row">
                            <button class="mini-btn" id="applySpeedAllBtn">Apply Speed to All</button>
                        </div>
                    </div>

                    <div class="section-card">
                        <div class="card-title"><span>📐 Format &amp; Add Scene</span></div>
                        <div class="ctrl-grid">
                            <div class="field">
                                <label>Aspect Ratio</label>
                                <select id="aspectRatioSel">${aspectSelHtml}</select>
                            </div>
                            <div class="field">
                                <label>Insert Scene</label>
                                <div class="btn-row">
                                    <select id="addSceneTypeSel" style="flex:1;">${sceneTypeOptionsHTML}</select>
                                    <button class="sm-btn" style="background:#15803d; padding:5px 9px;" id="addClipBtn">+</button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                <div class="tab-pane" id="pane_audio">
                    <div class="section-card">
                        <div class="card-title"><span>🎙 Custom Voiceover Upload</span></div>
                        <div style="font-size:10.5px; color:#fde047; font-weight:700;" id="audioSourceStatus">
                            Active: Procedural SFX + Mood Ambience (No TTS)
                        </div>
                        <div class="btn-row">
                            <button class="mini-btn warn" id="loadAudioTabBtn">📂 Upload Voiceover / Audio</button>
                            <button class="mini-btn danger" id="clearAudioBtn" style="flex:0 0 auto;">✕ Reset</button>
                        </div>
                    </div>

                    <div class="section-card">
                        <div class="card-title"><span>🎬 Procedural SFX &amp; Mood Music</span></div>
                        <div class="ctrl-grid">
                            <div class="field">
                                <label>Background Mood</label>
                                <select id="musicMoodSel">
                                    <option value="mystery" selected>Mystery Suspense</option>
                                    <option value="horror">Horror / Haunted Suspense</option>
                                    <option value="action">Action / Chase Tension</option>
                                    <option value="comedy">Light Comedy</option>
                                    <option value="emotional">Emotional Flute/Piano</option>
                                    <option value="none">None</option>
                                </select>
                            </div>
                            <div class="field">
                                <label>Music Vol <span id="musicVolLbl">50%</span></label>
                                <input type="range" id="musicVolRange" min="0" max="150" step="5" value="50" />
                            </div>
                            <div class="field">
                                <label>SFX Volume <span id="sfxVolLbl">100%</span></label>
                                <input type="range" id="sfxVolRange" min="0" max="200" step="5" value="100" />
                            </div>
                            <div class="field">
                                <label>Voiceover Vol <span id="volValLbl">100%</span></label>
                                <input type="range" id="audioVolRange" min="0" max="200" step="5" value="100" />
                            </div>
                        </div>
                        <div class="field">
                            <label>Voiceover Sync <span id="audOffsetLbl">0.0s</span></label>
                            <div class="btn-row">
                                <button class="sm-btn" id="audOffsetMinus">-0.2s</button>
                                <input type="range" id="audOffsetRange" min="-5.0" max="5.0" step="0.1" value="0.0" style="flex:1;" />
                                <button class="sm-btn" id="audOffsetPlus">+0.2s</button>
                            </div>
                        </div>
                        <div class="field">
                            <label>Voiceover Trim Start <span id="audTrimLbl">0.0s</span></label>
                            <input type="range" id="audTrimRange" min="0" max="15" step="0.1" value="0.0" />
                        </div>
                        <div class="toggle-row">
                            <label class="chk-label"><input type="checkbox" id="audioEnableChk" checked /> Audio ON</label>
                            <label class="chk-label"><input type="checkbox" id="sfxEnableChk" checked /> SFX ON</label>
                            <label class="chk-label"><input type="checkbox" id="musicEnableChk" checked /> Music ON</label>
                        </div>
                    </div>
                </div>

                <div class="tab-pane" id="pane_subtitles">
                    <div class="section-card">
                        <div class="ctrl-grid">
                            <div class="field">
                                <label>Language</label>
                                <select id="langSel">${langSelHtml}</select>
                            </div>
                            <div class="field">
                                <label>Position <span id="posValLbl">83%</span></label>
                                <input type="range" id="posYRange" min="14" max="88" value="83" />
                            </div>
                            <div class="field full">
                                <label>Font Size <span id="sizeValLbl">20px</span></label>
                                <input type="range" id="fontSizeRange" min="14" max="28" value="20" />
                            </div>
                        </div>
                        <div class="field">
                            <label>10 Subtitle Styles (Preview &amp; MP4)</label>
                            <div class="sub-style-grid" id="subStyleGrid">
                                <button type="button" class="sub-style-card active" data-substyle="classicGold">
                                    <span class="sub-style-preview" style="background:#111827; color:#fff; text-shadow:0 1px 2px #000;">Bold <b style="color:#facc15;">Gold</b></span>
                                    <span class="sub-style-name">1. Classic Bold Pop</span>
                                </button>
                                <button type="button" class="sub-style-card" data-substyle="neonCyber">
                                    <span class="sub-style-preview" style="background:#090d16; border:1px solid #22d3ee; color:#22d3ee; text-shadow:0 0 6px #f472b6;">Neon <b style="color:#f472b6;">Glow</b></span>
                                    <span class="sub-style-name">2. Neon Cyber Glow</span>
                                </button>
                                <button type="button" class="sub-style-card" data-substyle="sunsetGradient">
                                    <span class="sub-style-preview" style="background:linear-gradient(90deg,#f97316,#ec4899); color:#fff;">Sunset <b style="color:#fef08a;">Pop</b></span>
                                    <span class="sub-style-name">3. Sunset Gradient</span>
                                </button>
                                <button type="button" class="sub-style-card" data-substyle="comicYellow">
                                    <span class="sub-style-preview" style="background:#facc15; border:1.5px solid #111827; color:#111827;">Comic <b style="color:#dc2626;">Box</b></span>
                                    <span class="sub-style-name">4. Comic Yellow Box</span>
                                </button>
                                <button type="button" class="sub-style-card" data-substyle="royalGlass">
                                    <span class="sub-style-preview" style="background:rgba(76,29,149,0.9); border:1px solid #c4b5fd; color:#fff;">Royal <b style="color:#facc15;">Glass</b></span>
                                    <span class="sub-style-name">5. Royal Purple Glass</span>
                                </button>
                                <button type="button" class="sub-style-card" data-substyle="fireLava">
                                    <span class="sub-style-preview" style="background:#1c0a0a; color:#fff; text-shadow:0 0 6px #ef4444;">Fire <b style="color:#fb923c;">Lava</b></span>
                                    <span class="sub-style-name">6. Fire Lava Burst</span>
                                </button>
                                <button type="button" class="sub-style-card" data-substyle="mintFresh">
                                    <span class="sub-style-preview" style="background:rgba(6,95,70,0.92); border:1px solid #34d399; color:#fff;">Mint <b style="color:#bef264;">Fresh</b></span>
                                    <span class="sub-style-name">7. Mint Emerald Pill</span>
                                </button>
                                <button type="button" class="sub-style-card" data-substyle="electricBlue">
                                    <span class="sub-style-preview" style="background:#0f172a; border-left:3px solid #38bdf8; border-right:3px solid #38bdf8; color:#fff;">Cinema <b style="color:#38bdf8;">Blue</b></span>
                                    <span class="sub-style-name">8. Electric Cinema</span>
                                </button>
                                <button type="button" class="sub-style-card" data-substyle="tornPaper">
                                    <span class="sub-style-preview" style="background:#f7f4ec; color:#1f2937;">Torn <b style="color:#dc2626;">Viral</b></span>
                                    <span class="sub-style-name">9. Torn-Paper Viral</span>
                                </button>
                                <button type="button" class="sub-style-card" data-substyle="rainbowPop">
                                    <span class="sub-style-preview" style="background:#111827; color:#4ade80; text-shadow:0 1px 2px #000;"><b style="color:#facc15;">Rain</b><b style="color:#38bdf8;">bow</b> <b style="color:#fb7185;">Pop</b></span>
                                    <span class="sub-style-name">10. Rainbow Word Pop</span>
                                </button>
                            </div>
                        </div>
                        <div class="btn-row">
                            <button class="mini-btn" id="addLineNowBtn">+ Add Line</button>
                            <button class="mini-btn warn" id="autoSyncBeatsBtn" title="Auto-distribute lines evenly across video">⚡ Auto-Sync</button>
                            <button class="mini-btn sec" id="downloadSrtDrawerBtn">⬇ .SRT</button>
                        </div>
                        <div class="toggle-row">
                            <label class="chk-label"><input type="checkbox" id="bgPillChk" /> Extra Backdrop Pill</label>
                            <label class="chk-label"><input type="checkbox" id="subEnableChk" checked /> Subtitles ON</label>
                        </div>
                    </div>

                    <div class="card-title">
                        <span>Per-Line Sync & Text Editor</span>
                        <span id="lineCountBadge">${STORY.beats.length} Lines</span>
                    </div>
                    <div class="sub-lines-list" id="subLinesList"></div>
                </div>
            </div>
        </div>
    `;

    const $ = id => shadow.getElementById(id);
    const adBackdrop = $('adBackdrop');
    const adCard = $('adCard');
    const studioDrawer = $('studioDrawer');
    const drawerResizer = $('drawerResizer');
    const drawerDragHeader = $('drawerDragHeader');
    const inshotScroll = $('inshotScroll');
    const inshotTracksInner = $('inshotTracksInner');
    const inshotRuler = $('inshotRuler');
    const inshotVideoTrack = $('inshotVideoTrack');
    const inshotSubsTrack = $('inshotSubsTrack');
    const inshotPlayhead = $('inshotPlayhead');
    const waveCanvas = $('waveCanvas');
    const waveCtx = waveCanvas.getContext('2d');
    const subLinesList = $('subLinesList');

    const previewCanvas = $('previewCanvas');
    const previewCtx = previewCanvas.getContext('2d', { alpha: false });
    const stageCanvas = document.createElement('canvas');
    stageCanvas.width = 360;
    stageCanvas.height = 640;
    const stageCtx = stageCanvas.getContext('2d', { alpha: false });

    const exportCanvas = document.createElement('canvas');
    const exportCtx = exportCanvas.getContext('2d', { alpha: false });

    function applyAspectRatioUI() {
        const fmt = getCurrentFormat();
        previewCanvas.width = fmt.pW;
        previewCanvas.height = fmt.pH;
        adCard.style.aspectRatio = `${fmt.vW} / ${fmt.vH}`;
        adCard.classList.toggle('is-wide', fmt.vW > fmt.vH);
        adCard.classList.toggle('is-square', fmt.vW === fmt.vH);
        if ($('aspectRatioSel')) $('aspectRatioSel').value = studioState.aspectRatio;
    }
    applyAspectRatioUI();

    function notifyParent(type, payload = {}) {
        try {
            if (window.parent && window.parent !== window) {
                window.parent.postMessage({ source: 'zuppo-studio-preview', type, ...payload }, '*');
            }
        } catch (e) {}
    }

    // =========================================================================
    // 5. AUDIO ENGINE & WAVEFORM PEAKS EXTRACTOR
    // =========================================================================
    let isMuted = false;
    let audioCtx = null, speakerGain = null;
    let loadedAudioBuffer = null;
    let waveformPeaks = null;
    let activeBufferSource = null;

    function ensureAudio() {
        if (!audioCtx) {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            audioCtx = new Ctx();
            speakerGain = audioCtx.createGain();
            speakerGain.gain.value = isMuted ? 0 : (studioState.audioVolume / 100);
            speakerGain.connect(audioCtx.destination);
        }
        if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    }

    function updateLiveAudioGain() {
        if (speakerGain) {
            speakerGain.gain.value = isMuted ? 0 : (studioState.audioVolume / 100);
        }
    }

    function stopLoadedBufferPlayback() {
        if (activeBufferSource) {
            try { activeBufferSource.stop(); } catch (e) {}
            try { activeBufferSource.disconnect(); } catch (e) {}
            activeBufferSource = null;
        }
    }

    function playLoadedBufferFrom(videoElapsedSec) {
        stopLoadedBufferPlayback();
        if (!loadedAudioBuffer || !studioState.audioEnabled) return;
        ensureAudio();
        updateLiveAudioGain();

        const effectiveVideoTime = videoElapsedSec - studioState.audioOffset;
        if (effectiveVideoTime < 0) {
            const delaySec = Math.abs(effectiveVideoTime);
            const bufferOffset = studioState.audioTrimStart;
            if (bufferOffset >= loadedAudioBuffer.duration) return;
            const src = audioCtx.createBufferSource();
            src.buffer = loadedAudioBuffer;
            if (speakerGain) src.connect(speakerGain);
            src.start(audioCtx.currentTime + delaySec, bufferOffset);
            activeBufferSource = src;
        } else {
            const bufferOffset = studioState.audioTrimStart + effectiveVideoTime;
            if (bufferOffset >= loadedAudioBuffer.duration) return;
            const src = audioCtx.createBufferSource();
            src.buffer = loadedAudioBuffer;
            if (speakerGain) src.connect(speakerGain);
            src.start(0, bufferOffset);
            activeBufferSource = src;
        }
    }

    function computeWaveformPeaks(audioBuf, buckets = 240) {
        const ch = audioBuf.getChannelData(0);
        const blockSize = Math.max(1, Math.floor(ch.length / buckets));
        const peaks = new Float32Array(buckets);
        for (let i = 0; i < buckets; i++) {
            let max = 0;
            const start = i * blockSize;
            for (let j = 0; j < blockSize && start + j < ch.length; j += 8) {
                const v = Math.abs(ch[start + j]);
                if (v > max) max = v;
            }
            peaks[i] = max;
        }
        return peaks;
    }

    function _openAudioIdb() {
        return new Promise((resolve, reject) => {
            if (!window.indexedDB) return reject(new Error('no-idb'));
            const req = window.indexedDB.open('zuppo_audio_cache_v1', 1);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains('audioFiles')) db.createObjectStore('audioFiles');
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }
    async function saveAudioToIdb(runId, name, arrayBuf) {
        try {
            const db = await _openAudioIdb();
            const tx = db.transaction('audioFiles', 'readwrite');
            tx.objectStore('audioFiles').put({ name, bytes: arrayBuf }, runId);
        } catch (e) {}
    }
    async function loadAudioFromIdb(runId) {
        try {
            const db = await _openAudioIdb();
            return await new Promise(resolve => {
                const tx = db.transaction('audioFiles', 'readonly');
                const r = tx.objectStore('audioFiles').get(runId);
                r.onsuccess = () => resolve(r.result || null);
                r.onerror = () => resolve(null);
            });
        } catch (e) { return null; }
    }
    async function deleteAudioFromIdb(runId) {
        try {
            const db = await _openAudioIdb();
            const tx = db.transaction('audioFiles', 'readwrite');
            tx.objectStore('audioFiles').delete(runId);
        } catch (e) {}
    }

    async function loadAudioOrVideoFile(file) {
        if (!file) return;
        $('audioSourceStatus').textContent = '⏳ Decoding audio...';
        try {
            ensureAudio();
            const bytes = await file.arrayBuffer();
            const bytesCopy = bytes.slice(0);
            loadedAudioBuffer = await audioCtx.decodeAudioData(bytes);
            waveformPeaks = computeWaveformPeaks(loadedAudioBuffer, 260);
            saveAudioToIdb(STORY.id || 'default', file.name, bytesCopy);
            $('audioSourceStatus').textContent = `✓ Loaded: ${file.name} (${loadedAudioBuffer.duration.toFixed(1)}s)`;
            cachedBlob = cachedQuality = null;
            updateDownloadLabel();
            renderInShotTimeline();
            if (!isPaused && !isEnded) playLoadedBufferFrom(elapsed);
        } catch (err) {
            $('audioSourceStatus').textContent = `Error: ${err.message}`;
        }
    }

    async function loadAudioFromUrl(url) {
        if (!url) return;
        try {
            ensureAudio();
            const resp = await fetch(url);
            if (!resp.ok) return;
            const bytes = await resp.arrayBuffer();
            loadedAudioBuffer = await audioCtx.decodeAudioData(bytes);
            waveformPeaks = computeWaveformPeaks(loadedAudioBuffer, 260);
            $('audioSourceStatus').textContent = `✓ Loaded Attached Audio (${loadedAudioBuffer.duration.toFixed(1)}s)`;
            renderInShotTimeline();
            if (!isPaused && !isEnded) playLoadedBufferFrom(elapsed);
        } catch (e) {}
    }

    function createNoiseBuffer(ctx, durSec = 0.5, pink = false) {
        const sr = ctx.sampleRate || 44100;
        const len = Math.max(256, Math.floor(sr * durSec));
        const buf = ctx.createBuffer(1, len, sr);
        const data = buf.getChannelData(0);
        let b0 = 0, b1 = 0, b2 = 0;
        for (let i = 0; i < len; i++) {
            const w = Math.random() * 2 - 1;
            if (pink) {
                b0 = 0.997 * b0 + w * 0.029;
                b1 = 0.985 * b1 + w * 0.032;
                b2 = 0.950 * b2 + w * 0.048;
                data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + w * 0.05) * 2.2));
            } else {
                data[i] = w;
            }
        }
        return buf;
    }

    function scheduleProceduralSfx(ctx, destNode, rawType, startTime, volMul = 1.0) {
        const t = Math.max(0, startTime);
        const v = Math.max(0, Math.min(2.0, volMul));
        if (v <= 0.01) return;
        const kind = String(rawType || 'pop').trim();
        const low = kind.toLowerCase();

        const makeGain = (peak, attack, decay, endAt) => {
            const g = ctx.createGain();
            g.gain.setValueAtTime(0.0001, t);
            g.gain.linearRampToValueAtTime(Math.max(0.0005, peak * v), t + attack);
            g.gain.exponentialRampToValueAtTime(0.0001, t + Math.max(attack + 0.02, decay));
            g.connect(destNode);
            return g;
        };

        if (low === 'mysteryintro') {
            const sub = ctx.createOscillator(); sub.type = 'sine';
            sub.frequency.setValueAtTime(92, t); sub.frequency.exponentialRampToValueAtTime(44, t + 0.95);
            const gSub = makeGain(0.28, 0.04, 1.0, t + 1.05);
            sub.connect(gSub); sub.start(t); sub.stop(t + 1.08);
            [220, 261.63, 329.63].forEach((f, i) => {
                const pad = ctx.createOscillator(); pad.type = 'triangle';
                pad.frequency.setValueAtTime(f, t + i * 0.05);
                const gp = makeGain(0.055, 0.14, 1.15, t + 1.25);
                pad.connect(gp); pad.start(t + i * 0.05); pad.stop(t + 1.25);
            });
        } else if (low === 'nightambience') {
            const ns = ctx.createBufferSource(); ns.buffer = createNoiseBuffer(ctx, 1.3, true);
            const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.setValueAtTime(950, t); bp.Q.value = 1.6;
            const gn = makeGain(0.045, 0.25, 1.25, t + 1.3);
            ns.connect(bp); bp.connect(gn); ns.start(t); ns.stop(t + 1.3);
            const ch = ctx.createOscillator(); ch.type = 'sine'; ch.frequency.setValueAtTime(3450, t + 0.3);
            const gc = ctx.createGain(); gc.gain.setValueAtTime(0.0001, t + 0.3); gc.gain.linearRampToValueAtTime(0.02 * v, t + 0.34); gc.gain.exponentialRampToValueAtTime(0.0001, t + 0.48);
            ch.connect(gc); gc.connect(destNode); ch.start(t + 0.3); ch.stop(t + 0.5);
        } else if (low === 'snoresoft' || low === 'peacefulchime' || low === 'nightchime') {
            [523.25, 783.99].forEach((f, i) => {
                const osc = ctx.createOscillator(); osc.type = 'sine';
                osc.frequency.setValueAtTime(f, t + i * 0.09);
                const g = makeGain(0.11, 0.02, 0.72, t + 0.8);
                osc.connect(g); osc.start(t + i * 0.09); osc.stop(t + 0.85);
            });
        } else if (low === 'vaultcreak' || low === 'safeopen' || low === 'gatecreak') {
            const ns = ctx.createBufferSource(); ns.buffer = createNoiseBuffer(ctx, 0.55, false);
            const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 8;
            bp.frequency.setValueAtTime(low === 'gatecreak' ? 380 : 540, t);
            bp.frequency.exponentialRampToValueAtTime(low === 'gatecreak' ? 680 : 280, t + 0.48);
            const gn = makeGain(0.16, 0.04, 0.52, t + 0.55);
            ns.connect(bp); bp.connect(gn); ns.start(t); ns.stop(t + 0.55);
            const clunk = ctx.createOscillator(); clunk.type = 'triangle';
            clunk.frequency.setValueAtTime(145, t + 0.02); clunk.frequency.exponentialRampToValueAtTime(52, t + 0.14);
            const gc = makeGain(0.22, 0.005, 0.15, t + 0.16);
            clunk.connect(gc); clunk.start(t + 0.02); clunk.stop(t + 0.17);
        } else if (low === 'goldwatchtick' || low === 'sparkleping' || low === 'sparkle' || low === 'ting') {
            const freqs = low === 'goldwatchtick' ? [1320, 1980] : [1567.98, 2093.0, 2637.0];
            freqs.forEach((f, idx) => {
                const osc = ctx.createOscillator(); osc.type = 'sine';
                osc.frequency.setValueAtTime(f, t + idx * 0.055);
                const g = ctx.createGain();
                g.gain.setValueAtTime(0.0001, t + idx * 0.055);
                g.gain.linearRampToValueAtTime(0.12 * v, t + idx * 0.055 + 0.01);
                g.gain.exponentialRampToValueAtTime(0.0001, t + idx * 0.055 + 0.36);
                osc.connect(g); g.connect(destNode);
                osc.start(t + idx * 0.055); osc.stop(t + idx * 0.055 + 0.38);
            });
        } else if (low === 'shocksting' || low === 'dundun' || low === 'heartbreak') {
            [110, 130.81, 155.56].forEach((f, idx) => {
                const osc = ctx.createOscillator(); osc.type = 'sawtooth';
                osc.frequency.setValueAtTime(f, t); osc.frequency.exponentialRampToValueAtTime(f * 0.88, t + 0.65);
                const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(900, t); lp.frequency.exponentialRampToValueAtTime(220, t + 0.65);
                const g = makeGain(idx === 0 ? 0.18 : 0.11, 0.015, 0.72, t + 0.75);
                osc.connect(lp); lp.connect(g); osc.start(t); osc.stop(t + 0.76);
            });
        } else if (low === 'detectivestep') {
            [0, 0.24].forEach(off => {
                const osc = ctx.createOscillator(); osc.type = 'sine';
                osc.frequency.setValueAtTime(115, t + off); osc.frequency.exponentialRampToValueAtTime(46, t + off + 0.09);
                const g = ctx.createGain();
                g.gain.setValueAtTime(0.0001, t + off); g.gain.linearRampToValueAtTime(0.18 * v, t + off + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.11);
                osc.connect(g); g.connect(destNode); osc.start(t + off); osc.stop(t + off + 0.12);
            });
        } else if (low === 'waterpour' || low === 'splash') {
            const ns = ctx.createBufferSource(); ns.buffer = createNoiseBuffer(ctx, 0.85, true);
            const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2.4;
            bp.frequency.setValueAtTime(700, t); bp.frequency.linearRampToValueAtTime(1450, t + 0.4); bp.frequency.linearRampToValueAtTime(900, t + 0.82);
            const g = makeGain(0.18, 0.08, 0.82, t + 0.85);
            ns.connect(bp); bp.connect(g); ns.start(t); ns.stop(t + 0.85);
        } else if (low === 'ironsteamhiss') {
            const ns = ctx.createBufferSource(); ns.buffer = createNoiseBuffer(ctx, 0.6, false);
            const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.setValueAtTime(3200, t);
            const g = makeGain(0.14, 0.03, 0.56, t + 0.6);
            ns.connect(hp); hp.connect(g); ns.start(t); ns.stop(t + 0.6);
        } else if (low === 'cupclink' || low === 'teasip') {
            [2400, 3650].forEach((f, idx) => {
                const osc = ctx.createOscillator(); osc.type = 'sine';
                osc.frequency.setValueAtTime(f, t + idx * 0.03);
                const g = makeGain(0.10, 0.005, 0.22, t + 0.26);
                osc.connect(g); osc.start(t + idx * 0.03); osc.stop(t + 0.28);
            });
        } else if (low === 'clockticktock') {
            [0, 0.45, 0.90, 1.35].forEach((off, idx) => {
                const f = (idx % 2 === 0) ? 1050 : 820;
                const osc = ctx.createOscillator(); osc.type = 'triangle';
                osc.frequency.setValueAtTime(f, t + off); osc.frequency.exponentialRampToValueAtTime(f * 0.5, t + off + 0.045);
                const g = ctx.createGain();
                g.gain.setValueAtTime(0.0001, t + off); g.gain.linearRampToValueAtTime(0.16 * v, t + off + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.06);
                osc.connect(g); g.connect(destNode); osc.start(t + off); osc.stop(t + off + 0.07);
            });
        } else if (low === 'whoosh' || low === 'axechop' || low === 'knifescrape') {
            const ns = ctx.createBufferSource(); ns.buffer = createNoiseBuffer(ctx, 0.35, false);
            const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2.0;
            bp.frequency.setValueAtTime(320, t); bp.frequency.exponentialRampToValueAtTime(1900, t + 0.16); bp.frequency.exponentialRampToValueAtTime(420, t + 0.34);
            const g = makeGain(0.19, 0.03, 0.32, t + 0.35);
            ns.connect(bp); bp.connect(g); ns.start(t); ns.stop(t + 0.35);
        } else if (low === 'confettichime' || low === 'cheer' || low === 'punchlinesting') {
            const notes = low === 'punchlinesting' ? [523.25, 659.25, 783.99, 1046.5] : [587.33, 739.99, 880.0, 1174.66];
            notes.forEach((f, idx) => {
                const osc = ctx.createOscillator(); osc.type = 'triangle';
                osc.frequency.setValueAtTime(f, t + idx * 0.07);
                const g = ctx.createGain();
                g.gain.setValueAtTime(0.0001, t + idx * 0.07); g.gain.linearRampToValueAtTime(0.12 * v, t + idx * 0.07 + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, t + idx * 0.07 + 0.38);
                osc.connect(g); g.connect(destNode); osc.start(t + idx * 0.07); osc.stop(t + idx * 0.07 + 0.4);
            });
        } else if (low === 'thunder' || low === 'roar') {
            const ns = ctx.createBufferSource(); ns.buffer = createNoiseBuffer(ctx, 1.1, true);
            const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(340, t); lp.frequency.exponentialRampToValueAtTime(90, t + 1.0);
            const g = makeGain(0.28, 0.04, 1.05, t + 1.1);
            ns.connect(lp); lp.connect(g); ns.start(t); ns.stop(t + 1.1);
        } else if (low === 'horrordrone' || low === 'hauntedwind' || low === 'eerie' || low === 'spooky') {
            [55.0, 58.27, 110.0].forEach((f, idx) => {
                const osc = ctx.createOscillator(); osc.type = idx === 2 ? 'triangle' : 'sawtooth';
                osc.frequency.setValueAtTime(f, t); osc.frequency.linearRampToValueAtTime(f * 0.94, t + 1.5);
                const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(240, t);
                const g = makeGain(idx === 0 ? 0.14 : 0.08, 0.25, 1.5, t + 1.6);
                osc.connect(lp); lp.connect(g); osc.start(t); osc.stop(t + 1.65);
            });
            const ns = ctx.createBufferSource(); ns.buffer = createNoiseBuffer(ctx, 1.5, true);
            const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 3.2; bp.frequency.setValueAtTime(380, t); bp.frequency.linearRampToValueAtTime(620, t + 0.8); bp.frequency.linearRampToValueAtTime(260, t + 1.5);
            const gn = makeGain(0.10, 0.2, 1.45, t + 1.55);
            ns.connect(bp); bp.connect(gn); ns.start(t); ns.stop(t + 1.55);
        } else if (low === 'ghostwhisper' || low === 'whisper') {
            const ns = ctx.createBufferSource(); ns.buffer = createNoiseBuffer(ctx, 0.9, false);
            const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 4.5;
            bp.frequency.setValueAtTime(1800, t); bp.frequency.exponentialRampToValueAtTime(2900, t + 0.4); bp.frequency.exponentialRampToValueAtTime(1200, t + 0.88);
            const g = makeGain(0.13, 0.12, 0.85, t + 0.9);
            ns.connect(bp); bp.connect(g); ns.start(t); ns.stop(t + 0.9);
        } else if (low === 'heartbeat' || low === 'thump') {
            [0, 0.22].forEach((off, idx) => {
                const osc = ctx.createOscillator(); osc.type = 'sine';
                osc.frequency.setValueAtTime(idx === 0 ? 78 : 68, t + off);
                osc.frequency.exponentialRampToValueAtTime(36, t + off + 0.14);
                const g = ctx.createGain();
                g.gain.setValueAtTime(0.0001, t + off);
                g.gain.linearRampToValueAtTime((idx === 0 ? 0.30 : 0.22) * v, t + off + 0.015);
                g.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.18);
                osc.connect(g); g.connect(destNode); osc.start(t + off); osc.stop(t + off + 0.2);
            });
        } else if (low === 'jumpscare' || low === 'screamsting') {
            [220, 233.08, 466.16, 659.25].forEach(f => {
                const osc = ctx.createOscillator(); osc.type = 'sawtooth';
                osc.frequency.setValueAtTime(f * 1.15, t); osc.frequency.exponentialRampToValueAtTime(f * 0.72, t + 0.55);
                const g = makeGain(0.14, 0.008, 0.52, t + 0.58);
                osc.connect(g); osc.start(t); osc.stop(t + 0.6);
            });
            const ns = ctx.createBufferSource(); ns.buffer = createNoiseBuffer(ctx, 0.45, false);
            const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.setValueAtTime(2200, t);
            const gn = makeGain(0.22, 0.006, 0.42, t + 0.45);
            ns.connect(bp); bp.connect(gn); ns.start(t); ns.stop(t + 0.45);
        } else if (low === 'doorslam' || low === 'heavythud') {
            const osc = ctx.createOscillator(); osc.type = 'triangle';
            osc.frequency.setValueAtTime(140, t); osc.frequency.exponentialRampToValueAtTime(38, t + 0.22);
            const g = makeGain(0.32, 0.004, 0.24, t + 0.26);
            osc.connect(g); osc.start(t); osc.stop(t + 0.28);
            const ns = ctx.createBufferSource(); ns.buffer = createNoiseBuffer(ctx, 0.25, true);
            const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(650, t);
            const gn = makeGain(0.22, 0.005, 0.2, t + 0.24);
            ns.connect(lp); lp.connect(gn); ns.start(t); ns.stop(t + 0.25);
        } else if (low === 'footstepssnow' || low === 'footsteps') {
            [0, 0.34].forEach(off => {
                const ns = ctx.createBufferSource(); ns.buffer = createNoiseBuffer(ctx, 0.14, true);
                const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.6; bp.frequency.setValueAtTime(950, t + off);
                const g = ctx.createGain();
                g.gain.setValueAtTime(0.0001, t + off);
                g.gain.linearRampToValueAtTime(0.16 * v, t + off + 0.015);
                g.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.13);
                ns.connect(bp); bp.connect(g); g.connect(destNode); ns.start(t + off); ns.stop(t + off + 0.14);
            });
        } else if (low === 'rainloop' || low === 'rain') {
            const ns = ctx.createBufferSource(); ns.buffer = createNoiseBuffer(ctx, 1.4, true);
            const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 0.8; bp.frequency.setValueAtTime(1600, t);
            const g = makeGain(0.11, 0.18, 1.32, t + 1.4);
            ns.connect(bp); bp.connect(g); ns.start(t); ns.stop(t + 1.4);
        } else if (low === 'firecrackle' || low === 'fire') {
            const ns = ctx.createBufferSource(); ns.buffer = createNoiseBuffer(ctx, 0.9, false);
            const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2.2; bp.frequency.setValueAtTime(2400, t);
            const g = makeGain(0.12, 0.06, 0.82, t + 0.9);
            ns.connect(bp); bp.connect(g); ns.start(t); ns.stop(t + 0.9);
        } else if (low === 'glassshatter' || low === 'glass') {
            [2100, 3150, 4400, 5600].forEach((f, idx) => {
                const osc = ctx.createOscillator(); osc.type = 'triangle';
                osc.frequency.setValueAtTime(f, t + idx * 0.018);
                const g = makeGain(0.11, 0.003, 0.22, t + 0.26);
                osc.connect(g); osc.start(t + idx * 0.018); osc.stop(t + 0.28);
            });
            const ns = ctx.createBufferSource(); ns.buffer = createNoiseBuffer(ctx, 0.28, false);
            const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.setValueAtTime(2600, t);
            const gn = makeGain(0.18, 0.004, 0.24, t + 0.28);
            ns.connect(hp); hp.connect(gn); ns.start(t); ns.stop(t + 0.28);
        } else if (low === 'tensionriser' || low === 'riser') {
            const osc = ctx.createOscillator(); osc.type = 'sawtooth';
            osc.frequency.setValueAtTime(95, t); osc.frequency.exponentialRampToValueAtTime(520, t + 1.2);
            const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(400, t); lp.frequency.exponentialRampToValueAtTime(2400, t + 1.2);
            const g = makeGain(0.15, 0.9, 1.15, t + 1.25);
            osc.connect(lp); lp.connect(g); osc.start(t); osc.stop(t + 1.28);
        } else if (low === 'blooddrip' || low === 'waterdrop' || low === 'drip') {
            const osc = ctx.createOscillator(); osc.type = 'sine';
            osc.frequency.setValueAtTime(580, t); osc.frequency.exponentialRampToValueAtTime(1240, t + 0.075);
            const g = makeGain(0.16, 0.004, 0.085, t + 0.1);
            osc.connect(g); osc.start(t); osc.stop(t + 0.11);
        } else if (low === 'trainhorn' || low === 'trainwhistle') {
            [311.13, 392.00].forEach((f) => {
                const osc = ctx.createOscillator(); osc.type = 'sawtooth';
                osc.frequency.setValueAtTime(f, t); osc.frequency.linearRampToValueAtTime(f * 0.98, t + 0.9);
                const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(1100, t);
                const g = makeGain(0.14, 0.08, 0.95, t + 1.0);
                osc.connect(lp); lp.connect(g); osc.start(t); osc.stop(t + 1.05);
            });
        } else if (low === 'trainchug' || low === 'railwayambience') {
            for (let k = 0; k < 4; k++) {
                const off = k * 0.28;
                const ns = ctx.createBufferSource(); ns.buffer = createNoiseBuffer(ctx, 0.16, true);
                const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(420, t + off);
                const g = ctx.createGain();
                g.gain.setValueAtTime(0.0001, t + off);
                g.gain.linearRampToValueAtTime(0.14 * v, t + off + 0.02);
                g.gain.exponentialRampToValueAtTime(0.0001, t + off + 0.15);
                ns.connect(lp); lp.connect(g); g.connect(destNode); ns.start(t + off); ns.stop(t + off + 0.16);
            }
        } else if (low === 'impactthud' || low === 'impact') {
            const osc = ctx.createOscillator(); osc.type = 'sine';
            osc.frequency.setValueAtTime(128, t); osc.frequency.exponentialRampToValueAtTime(36, t + 0.2);
            const g = makeGain(0.28, 0.004, 0.22, t + 0.24);
            osc.connect(g); osc.start(t); osc.stop(t + 0.25);
        } else if (low === 'scaredgasp' || low === 'gasp') {
            const ns = ctx.createBufferSource(); ns.buffer = createNoiseBuffer(ctx, 0.35, false);
            const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 3.5;
            bp.frequency.setValueAtTime(750, t); bp.frequency.exponentialRampToValueAtTime(1450, t + 0.25);
            const g = makeGain(0.15, 0.02, 0.32, t + 0.35);
            ns.connect(bp); bp.connect(g); ns.start(t); ns.stop(t + 0.35);
        } else {
            // Crisp UI pop / click
            const osc = ctx.createOscillator(); osc.type = 'sine';
            osc.frequency.setValueAtTime(low === 'uiclick' ? 920 : 620, t);
            osc.frequency.exponentialRampToValueAtTime(low === 'uiclick' ? 420 : 980, t + 0.09);
            const g = makeGain(0.14, 0.008, 0.11, t + 0.12);
            osc.connect(g); osc.start(t); osc.stop(t + 0.13);
        }
    }

    function scheduleMoodMusicLayer(ctx, destNode, mood, startTime, totalDur, volMul = 0.5) {
        if (!mood || mood === 'none' || !studioState.musicEnabled || volMul <= 0.01) return;
        const patterns = {
            mystery:   { notes: [146.83, 174.61, 164.81, 138.59], step: 1.5, wave: 'triangle', amp: 0.036 },
            horror:    { notes: [98.00, 103.83, 92.50, 82.41],    step: 1.8, wave: 'sawtooth', amp: 0.022 },
            action:    { notes: [164.81, 196.00, 220.00, 246.94], step: 0.45, wave: 'triangle', amp: 0.034 },
            comedy:    { notes: [261.63, 329.63, 392.00, 329.63], step: 0.75, wave: 'triangle', amp: 0.032 },
            emotional: { notes: [220.00, 261.63, 293.66, 246.94], step: 1.6, wave: 'sine', amp: 0.038 }
        };
        const cfg = patterns[mood] || patterns.mystery;
        const baseNow = ctx.currentTime || 0;
        for (let off = 0; off < totalDur; off += cfg.step) {
            const at = startTime + off;
            const f = cfg.notes[Math.floor(off / cfg.step) % cfg.notes.length];
            const osc = ctx.createOscillator();
            const g = ctx.createGain();
            osc.type = cfg.wave;
            osc.frequency.setValueAtTime(f, at);
            const dur = Math.min(cfg.step * 0.92, totalDur - off);
            if (dur < 0.15) break;
            g.gain.setValueAtTime(0.0001, at);
            g.gain.linearRampToValueAtTime(cfg.amp * volMul, at + 0.12);
            g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
            osc.connect(g); g.connect(destNode);
            osc.start(at); osc.stop(at + dur + 0.03);
            if (baseNow && off > 12) break; // keep live schedule bounded; cue loop schedules chunks
        }
    }

    let lastMusicPulseBucket = -1;
    function triggerLiveAudioCues(videoT, cueState) {
        if (!studioState.audioEnabled || !cueState) return;
        // Subtle procedural Mood Bed pulses synced to video playhead (NO browser TTS / female voice!)
        if (studioState.musicEnabled && studioState.musicMood !== 'none' && !isMuted) {
            const stepMap = { comedy: 0.75, action: 0.45, horror: 1.8, emotional: 1.6, mystery: 1.5 };
            const stepSec = stepMap[studioState.musicMood] || 1.5;
            const bucket = Math.floor(videoT / stepSec);
            if (bucket !== lastMusicPulseBucket) {
                lastMusicPulseBucket = bucket;
                try {
                    ensureAudio();
                    if (speakerGain) {
                        const patterns = {
                            mystery:   { notes: [146.83, 174.61, 164.81, 138.59], wave: 'triangle', amp: 0.036 },
                            horror:    { notes: [98.00, 103.83, 92.50, 82.41],    wave: 'sawtooth', amp: 0.022 },
                            action:    { notes: [164.81, 196.00, 220.00, 246.94], wave: 'triangle', amp: 0.032 },
                            comedy:    { notes: [261.63, 329.63, 392.00, 329.63], wave: 'triangle', amp: 0.030 },
                            emotional: { notes: [220.00, 261.63, 293.66, 246.94], wave: 'sine', amp: 0.038 }
                        };
                        const cfg = patterns[studioState.musicMood] || patterns.mystery;
                        const f = cfg.notes[bucket % cfg.notes.length];
                        const now = audioCtx.currentTime;
                        const osc = audioCtx.createOscillator();
                        const g = audioCtx.createGain();
                        osc.type = cfg.wave;
                        osc.frequency.setValueAtTime(f, now);
                        g.gain.setValueAtTime(0.0001, now);
                        g.gain.linearRampToValueAtTime(cfg.amp * (studioState.musicVolume / 100), now + 0.10);
                        g.gain.exponentialRampToValueAtTime(0.0001, now + stepSec * 0.92);
                        osc.connect(g); g.connect(speakerGain);
                        osc.start(now); osc.stop(now + stepSec * 0.95);
                    }
                } catch (e) {}
            }
        }

        if (studioState.sfxEnabled && !isMuted) {
            STORY.sfx.forEach((c, i) => {
                const k = `sfx_${i}`;
                if (videoT >= c.at && !cueState.triggered.has(k)) {
                    cueState.triggered.add(k);
                    try {
                        ensureAudio();
                        if (speakerGain) scheduleProceduralSfx(audioCtx, speakerGain, c.type, audioCtx.currentTime, studioState.sfxVolume / 100);
                    } catch (e) {}
                }
            });
        }
    }

    async function renderFullOfflineAudioBuffer(sampleRate = 44100) {
        const totalDur = getTotalVideoDuration();
        const totalSamples = Math.ceil(totalDur * sampleRate);
        const offlineCtx = new OfflineAudioContext(2, totalSamples, sampleRate);
        if (!studioState.audioEnabled) return await offlineCtx.startRendering();

        const masterGain = offlineCtx.createGain();
        masterGain.gain.value = studioState.audioVolume / 100;
        masterGain.connect(offlineCtx.destination);

        if (studioState.sfxEnabled) {
            STORY.sfx.forEach(c => {
                if (c.at < totalDur) scheduleProceduralSfx(offlineCtx, masterGain, c.type, c.at, studioState.sfxVolume / 100);
            });
        }

        if (studioState.musicEnabled && studioState.musicMood !== 'none') {
            const patterns = {
                mystery:   { notes: [146.83, 174.61, 164.81, 138.59], step: 1.5, wave: 'triangle', amp: 0.036 },
                horror:    { notes: [98.00, 103.83, 92.50, 82.41],    step: 1.8, wave: 'sawtooth', amp: 0.022 },
                action:    { notes: [164.81, 196.00, 220.00, 246.94], step: 0.45, wave: 'triangle', amp: 0.032 },
                comedy:    { notes: [261.63, 329.63, 392.00, 329.63], step: 0.75, wave: 'triangle', amp: 0.030 },
                emotional: { notes: [220.00, 261.63, 293.66, 246.94], step: 1.6, wave: 'sine', amp: 0.038 }
            };
            const cfg = patterns[studioState.musicMood] || patterns.mystery;
            const mVol = studioState.musicVolume / 100;
            for (let t = 0; t < totalDur; t += cfg.step) {
                const f = cfg.notes[Math.floor(t / cfg.step) % cfg.notes.length];
                const dur = Math.min(cfg.step * 0.92, totalDur - t);
                if (dur < 0.15) break;
                const osc = offlineCtx.createOscillator();
                const g = offlineCtx.createGain();
                osc.type = cfg.wave;
                osc.frequency.setValueAtTime(f, t);
                g.gain.setValueAtTime(0.0001, t);
                g.gain.linearRampToValueAtTime(cfg.amp * mVol, t + 0.12);
                g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
                osc.connect(g); g.connect(masterGain);
                osc.start(t); osc.stop(t + dur + 0.02);
            }
        }

        if (loadedAudioBuffer) {
            const src = offlineCtx.createBufferSource();
            src.buffer = loadedAudioBuffer;
            src.connect(masterGain);
            if (studioState.audioOffset >= 0) {
                src.start(studioState.audioOffset, studioState.audioTrimStart);
            } else {
                const skip = studioState.audioTrimStart + Math.abs(studioState.audioOffset);
                if (skip < loadedAudioBuffer.duration) src.start(0, skip);
            }
        }
        return await offlineCtx.startRendering();
    }

    // =========================================================================
    // 6. SHARED HELPERS TOOLKIT + SANDBOXED IFRAME RENDERER (NO PARENT EVAL)
    // =========================================================================
    function createToolkitFactorySource() {
        return `
        const lerp = (a, b, f) => a + (b - a) * f;
        const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
        const smoothstep = (e0, e1, x) => { const t = clamp((x - e0) / ((e1 - e0) || 1), 0, 1); return t * t * (3 - 2 * t); };

        function drawWatermark(ctx, x = 180, y = 614) {
            ctx.save();
            const txt = __TOOLKIT_HANDLE__ || '@zuppo.ai4';
            ctx.font = '800 11px "Segoe UI", sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.lineJoin = 'round';
            ctx.strokeStyle = 'rgba(9, 13, 22, 0.78)';
            ctx.lineWidth = 2.6;
            ctx.strokeText(txt, x, y);
            ctx.fillStyle = 'rgba(255, 255, 255, 0.74)';
            ctx.fillText(txt, x, y);
            ctx.restore();
        }
        function drawTree(ctx, x, groundY, scale = 1.0) {
            ctx.save(); ctx.translate(x, groundY); ctx.scale(scale, scale);
            ctx.strokeStyle = '#090d16'; ctx.lineWidth = 2.4;
            ctx.fillStyle = '#7c4a21'; ctx.fillRect(-14, -125, 28, 125); ctx.strokeRect(-14, -125, 28, 125);
            // Outer silhouette pass first so internal circle intersections have ZERO black stroke glitches
            const blobs = [[-24, -142, 34], [24, -142, 34], [0, -168, 42]];
            ctx.fillStyle = '#090d16';
            ctx.beginPath();
            for (let i = 0; i < blobs.length; i++) {
                ctx.moveTo(blobs[i][0] + blobs[i][2] + 2.4, blobs[i][1]);
                ctx.arc(blobs[i][0], blobs[i][1], blobs[i][2] + 2.4, 0, Math.PI * 2);
            }
            ctx.fill();
            ctx.fillStyle = '#3b8c2a';
            ctx.beginPath();
            for (let i = 0; i < blobs.length; i++) {
                ctx.moveTo(blobs[i][0] + blobs[i][2], blobs[i][1]);
                ctx.arc(blobs[i][0], blobs[i][1], blobs[i][2], 0, Math.PI * 2);
            }
            ctx.fill();
            ctx.fillStyle = '#4ca638';
            ctx.beginPath(); ctx.arc(-6, -172, 24, 0, Math.PI * 2); ctx.fill();
            ctx.restore();
        }
        function drawCloud(ctx, x, y, scale = 1.0) {
            ctx.save(); ctx.translate(x, y); ctx.scale(scale, scale); ctx.fillStyle = '#ffffff';
            ctx.beginPath(); ctx.arc(-18, 4, 14, 0, Math.PI * 2); ctx.arc(0, -2, 18, 0, Math.PI * 2); ctx.arc(20, 4, 14, 0, Math.PI * 2);
            ctx.fill(); ctx.restore();
        }
        function drawBird(ctx, x, y, opts = {}, t = 0) {
            const sc = (opts && opts.scale) || 1.0;
            const col = (opts && opts.color) || '#1e293b';
            const spd = (opts && opts.flapSpeed) || 10;
            const flap = Math.sin(t * spd) * 7;
            ctx.save(); ctx.translate(x, y); ctx.scale(sc, sc);
            ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 2.4; ctx.lineCap = 'round';
            ctx.beginPath(); ctx.moveTo(-12, -2 + flap); ctx.quadraticCurveTo(-5, -10 - flap * 0.4, 0, 0);
            ctx.quadraticCurveTo(5, -10 - flap * 0.4, 12, -2 + flap); ctx.stroke();
            ctx.beginPath(); ctx.ellipse(0, 2, 6, 4, 0, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = '#f59e0b'; ctx.beginPath(); ctx.moveTo(5, 1); ctx.lineTo(11, 2.5); ctx.lineTo(5, 4); ctx.closePath(); ctx.fill();
            ctx.restore();
        }
        function drawBadge(ctx, text, x = 180, y = 62, bgColor = '#facc15', textColor = '#14100c', tiltRad = -0.03, maxW = 324) {
            const str = String(text || '').trim();
            if (!str) return;
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(tiltRad || 0);
            let fs = 14;
            let tw = 80;
            while (fs >= 9) {
                ctx.font = '900 ' + fs + 'px "Segoe UI", "Noto Sans Devanagari", sans-serif';
                const measured = ctx.measureText(str).width;
                if (measured + 26 <= maxW || fs === 9) {
                    tw = Math.min(maxW, Math.max(76, measured + 26));
                    break;
                }
                fs -= 1;
            }
            const bh = fs + 16;
            ctx.fillStyle = bgColor; ctx.strokeStyle = '#14100c'; ctx.lineWidth = 2.2;
            ctx.beginPath(); ctx.roundRect(-tw * 0.5, -bh * 0.5, tw, bh, 8); ctx.fill(); ctx.stroke();
            ctx.fillStyle = textColor; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText(str, 0, 1, tw - 18);
            ctx.restore();
        }
        function drawHeart(ctx, x, y, size = 14, color = '#ef4444', broken = false) {
            ctx.save(); ctx.translate(x, y);
            const s = size / 14; ctx.scale(s, s);
            ctx.fillStyle = color; ctx.strokeStyle = '#14100c'; ctx.lineWidth = 1.8;
            ctx.beginPath(); ctx.moveTo(0, 10); ctx.bezierCurveTo(-16, -2, -14, -14, 0, -6); ctx.bezierCurveTo(14, -14, 16, -2, 0, 10); ctx.fill(); ctx.stroke();
            if (broken) {
                ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2;
                ctx.beginPath(); ctx.moveTo(0, -6); ctx.lineTo(-3, 0); ctx.lineTo(2, 4); ctx.lineTo(-1, 9); ctx.stroke();
            }
            ctx.restore();
        }
        function drawFlame(ctx, x, y, scale = 1.0, t = 0) {
            const flick = Math.sin(t * 18) * 3;
            ctx.save(); ctx.translate(x, y); ctx.scale(scale, scale);
            ctx.fillStyle = '#f97316';
            ctx.beginPath(); ctx.moveTo(0, -26 + flick); ctx.quadraticCurveTo(14, -8, 9, 8); ctx.quadraticCurveTo(0, 14, -9, 8); ctx.quadraticCurveTo(-14, -8, 0, -26 + flick); ctx.fill();
            ctx.fillStyle = '#fde047';
            ctx.beginPath(); ctx.moveTo(0, -14 + flick * 0.6); ctx.quadraticCurveTo(7, -2, 4, 6); ctx.quadraticCurveTo(0, 10, -4, 6); ctx.quadraticCurveTo(-7, -2, 0, -14 + flick * 0.6); ctx.fill();
            ctx.restore();
        }
        function drawLightning(ctx, x, y, h = 110, t = 0) {
            if (Math.sin(t * 14) < -0.2) return;
            ctx.save(); ctx.strokeStyle = '#fef08a'; ctx.lineWidth = 3.5; ctx.lineCap = 'round';
            ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - 12, y + h * 0.38); ctx.lineTo(x + 6, y + h * 0.42); ctx.lineTo(x - 8, y + h); ctx.stroke();
            ctx.restore();
        }
        function drawChakuKnife(ctx, x, y, angle = 0, scale = 1.0) {
            ctx.save(); ctx.translate(x, y); ctx.rotate(angle); ctx.scale(scale, scale);
            ctx.strokeStyle = '#090d16'; ctx.lineWidth = 2;
            ctx.fillStyle = '#78350f'; ctx.beginPath(); ctx.roundRect(-14, -4, 16, 8, 2); ctx.fill(); ctx.stroke();
            ctx.fillStyle = '#e2e8f0'; ctx.beginPath(); ctx.moveTo(2, -5); ctx.lineTo(32, -3); ctx.quadraticCurveTo(38, 0, 30, 5); ctx.lineTo(2, 5); ctx.closePath(); ctx.fill(); ctx.stroke();
            ctx.restore();
        }
        function drawKulhadiAxe(ctx, x, y, angle = 0, scale = 1.0) {
            ctx.save(); ctx.translate(x, y); ctx.rotate(angle); ctx.scale(scale, scale);
            ctx.strokeStyle = '#090d16'; ctx.lineWidth = 2.2;
            ctx.fillStyle = '#854d0e'; ctx.beginPath(); ctx.roundRect(-6, -42, 7, 54, 3); ctx.fill(); ctx.stroke();
            ctx.fillStyle = '#94a3b8'; ctx.beginPath(); ctx.moveTo(1, -38); ctx.lineTo(24, -46); ctx.lineTo(24, -22); ctx.lineTo(1, -28); ctx.closePath(); ctx.fill(); ctx.stroke();
            ctx.restore();
        }
        function resolveCharProfile(idObj) {
            const raw = idObj || {};
            const pal = raw.palette || {};
            const traits = Array.isArray(raw.traits) ? raw.traits.map(v => String(v).toLowerCase()) : [];
            const species = String(raw.species || 'human').toLowerCase();
            const defaultFur = species === 'monkey' ? '#8c5327' : (species === 'lion' ? '#d97706' : (species === 'bear' ? '#78350f' : '#92400e'));
            return {
                id: raw.id || 'char1',
                species,
                skin: pal.skin || pal.belly || raw.skin || (species === 'monkey' ? '#f1c294' : '#f2b880'),
                skinShade: pal.skinShade || raw.skinShade || '#dc995d',
                hair: pal.hair || raw.hair || '#1a1412',
                fur: pal.fur || raw.fur || (species !== 'human' ? (pal.top || raw.top || defaultFur) : ''),
                furDark: pal.furDark || raw.furDark || '#633716',
                belly: pal.belly || raw.belly || pal.skin || '#f1c294',
                top: pal.top || raw.top || (species !== 'human' ? (pal.fur || raw.fur || defaultFur) : '#38bdf8'),
                topShade: pal.topShade || raw.topShade || pal.top || raw.top || '#0284c7',
                apron: raw.apron || '#f8fafc',
                hem: pal.bottom || raw.hem || '#1e293b',
                sandal: raw.sandal || '#78350f',
                outline: pal.outline || raw.outline || '#14100c',
                bodyW: raw.bodyW || 18,
                headR: raw.headR || 22,
                hasTie: Boolean(raw.hasTie || traits.includes('tie')),
                moustache: Boolean(raw.moustache || traits.includes('moustache') || traits.includes('mustache')),
                apronWear: Boolean(raw.apronWear || traits.includes('apron')),
                hasBun: Boolean(raw.hasBun || traits.includes('bun')),
                hasGlasses: Boolean(raw.hasGlasses || traits.includes('glasses') || traits.includes('specs')),
                hasCrown: Boolean(raw.hasCrown || traits.includes('crown')),
                hasHat: Boolean(raw.hasHat || traits.includes('hat') || traits.includes('cap')),
                hasBeard: Boolean(raw.hasBeard || traits.includes('beard')),
                hasTurban: Boolean(raw.hasTurban || traits.includes('turban') || traits.includes('pagdi')),
                hasSaree: Boolean(raw.hasSaree || traits.includes('saree') || traits.includes('dupatta')),
                hasHoodie: Boolean(raw.hasHoodie || traits.includes('hoodie')),
                hasHeadband: Boolean(raw.hasHeadband || traits.includes('headband')),
                hasHeadphones: Boolean(raw.hasHeadphones || traits.includes('headphones')),
                hasLongHair: Boolean(raw.hasLongHair || traits.includes('long_hair') || traits.includes('longhair')),
                hasSunglasses: Boolean(raw.hasSunglasses || traits.includes('sunglasses')),
                hasDoctorCoat: Boolean(raw.hasDoctorCoat || traits.includes('doctor_coat')),
                hasStethoscope: Boolean(raw.hasStethoscope || traits.includes('stethoscope')),
                hasLawyerRobe: Boolean(raw.hasLawyerRobe || traits.includes('lawyer_robe')),
                hasSafetyVest: Boolean(raw.hasSafetyVest || traits.includes('safety_vest')),
                hasChefHat: Boolean(raw.hasChefHat || traits.includes('chef_hat')),
                hasHardHat: Boolean(raw.hasHardHat || traits.includes('hard_hat')),
                hasPoliceCap: Boolean(raw.hasPoliceCap || traits.includes('police_cap')),
                hasNurseCap: Boolean(raw.hasNurseCap || traits.includes('nurse_cap')),
                hasSuitTie: Boolean(raw.hasSuitTie || traits.includes('suit_tie') || traits.includes('tie')),
                veil: pal.veil || raw.veil || '',
                trim: pal.trim || raw.trim || '#eab308',
                traits: Array.isArray(raw.traits) ? raw.traits : [],
                is3dClay: Boolean(raw.is3dClay || traits.includes('clay_3d') || traits.includes('3d_clay')),
                hasVeil: Boolean(raw.hasVeil || traits.includes('veil_ghoonghat') || traits.includes('ghoonghat')),
                hasGhagra: Boolean(raw.hasGhagra || traits.includes('pleated_ghagra') || traits.includes('ghagra')),
                wideEyes: Boolean(raw.wideEyes || traits.includes('wide_horror_eyes') || traits.includes('wide_eyes')),
                hasLantern: Boolean(raw.hasLantern || traits.includes('lantern')),
                hasGoldCuffs: Boolean(raw.hasGoldCuffs || traits.includes('gold_cuffs'))
            };
        }
        function drawAnimal(ctx, idObj, opts, t = 0) {
            const safeChar = resolveCharProfile(idObj);
            const sp = safeChar.species === 'human' ? 'monkey' : safeChar.species;
            const { x = 180, y = 450, facing = 1, scale = 1.0, pose = 'idle', emotion = 'happy', holdProp = null, sitting = false, seatedBehindDesk = false, deskTopY = 380 } = opts || {};
            if (sp === 'bird') { drawBird(ctx, x, y - 40, { scale, color: safeChar.top, flapSpeed: 10 }, t); return; }
            if (sp === 'ghost') {
                const floatY = Math.sin(t * 4) * 5;
                ctx.save(); ctx.translate(x, y + floatY); ctx.scale(scale, scale);
                ctx.fillStyle = safeChar.top === '#38bdf8' ? '#e2e8f0' : (safeChar.top || '#e2e8f0');
                ctx.strokeStyle = safeChar.outline; ctx.lineWidth = 2.2;
                ctx.beginPath(); ctx.arc(0, -82, 24, Math.PI, 0);
                ctx.lineTo(24, -18); ctx.lineTo(12, -26); ctx.lineTo(0, -18); ctx.lineTo(-12, -26); ctx.lineTo(-24, -18);
                ctx.closePath(); ctx.fill(); ctx.stroke();
                ctx.fillStyle = '#090d16';
                ctx.beginPath(); ctx.arc(-7, -82, 3.6, 0, Math.PI * 2); ctx.arc(7, -82, 3.6, 0, Math.PI * 2); ctx.fill();
                ctx.beginPath(); ctx.arc(0, -72, 5, 0.1 * Math.PI, 0.9 * Math.PI); ctx.stroke();
                ctx.restore();
                return;
            }
            if (sp === 'robot') {
                const robMetal = safeChar.top && safeChar.top !== '#38bdf8' ? safeChar.top : '#475569';
                ctx.save(); ctx.translate(x, y); ctx.scale(scale, scale);
                ctx.strokeStyle = '#090d16'; ctx.lineWidth = 2.2;
                ctx.fillStyle = '#334155'; ctx.fillRect(-10, -32, 7, 29); ctx.strokeRect(-10, -32, 7, 29);
                ctx.fillRect(3, -32, 7, 29); ctx.strokeRect(3, -32, 7, 29);
                ctx.fillStyle = robMetal; ctx.beginPath(); ctx.roundRect(-18, -82, 36, 50, 7); ctx.fill(); ctx.stroke();
                ctx.fillStyle = '#38bdf8'; ctx.fillRect(-8, -70, 16, 12); ctx.strokeRect(-8, -70, 16, 12);
                ctx.strokeStyle = '#64748b'; ctx.lineWidth = 4;
                ctx.beginPath(); ctx.moveTo(-18, -72); ctx.lineTo(-28, -46); ctx.moveTo(18, -72); ctx.lineTo(28, -46); ctx.stroke();
                ctx.strokeStyle = '#090d16'; ctx.lineWidth = 2.2;
                ctx.beginPath(); ctx.moveTo(0, -118); ctx.lineTo(0, -130); ctx.stroke();
                ctx.fillStyle = '#facc15'; ctx.beginPath(); ctx.arc(0, -132, 3.5, 0, Math.PI * 2); ctx.fill();
                ctx.fillStyle = robMetal; ctx.beginPath(); ctx.roundRect(-20, -118, 40, 34, 8); ctx.fill(); ctx.stroke();
                ctx.fillStyle = '#0f172a'; ctx.beginPath(); ctx.roundRect(-14, -110, 28, 15, 4); ctx.fill();
                ctx.fillStyle = '#38bdf8';
                ctx.beginPath(); ctx.arc(-6 + facing, -102, 3, 0, Math.PI * 2); ctx.arc(6 + facing, -102, 3, 0, Math.PI * 2); ctx.fill();
                ctx.restore();
                return;
            }
            const outlineCol = safeChar.outline;
            const furCol = safeChar.fur || safeChar.top || (sp === 'lion' ? '#d97706' : (sp === 'monkey' ? '#8c5327' : (sp === 'cow' ? '#f8fafc' : '#92400e')));
            const furLight = safeChar.belly || safeChar.skin || '#f1c294';
            const bodyW = sp === 'bear' ? 20 : 15;
            const headR = sp === 'bear' ? 21 : 19;

            ctx.fillStyle = 'rgba(15, 23, 42, 0.25)';
            ctx.beginPath(); ctx.ellipse(x, y, (bodyW + 3) * scale, 5.5 * scale, 0, 0, Math.PI * 2); ctx.fill();

            ctx.save(); ctx.translate(x, y); ctx.scale(scale, scale);
            if (seatedBehindDesk) {
                const maxLocalY = (deskTopY - y) / (scale || 1);
                ctx.beginPath(); ctx.rect(-140, -240, 280, maxLocalY + 240); ctx.clip();
            }

            // Species tail
            const wag = Math.sin(t * 7) * 8;
            ctx.strokeStyle = furCol; ctx.lineWidth = sp === 'monkey' ? 4.5 : 4; ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(-facing * (bodyW - 2), -42);
            ctx.bezierCurveTo(-facing * (bodyW + 22), -48 + wag, -facing * (bodyW + 32), -84 + wag, -facing * (bodyW + 14), -94 + wag);
            ctx.stroke();
            if (sp === 'lion') {
                ctx.fillStyle = '#78350f';
                ctx.beginPath(); ctx.arc(-facing * (bodyW + 14), -94 + wag, 5, 0, Math.PI * 2); ctx.fill();
            }

            const isMoving = pose === 'walk' || pose === 'run';
            const walkSw = isMoving ? Math.sin(t * (pose === 'run' ? 16 : 9)) * 8 : 0;
            const sitOff = sitting ? 14 : 0;
            ctx.strokeStyle = outlineCol; ctx.lineWidth = 2.4;
            ctx.beginPath();
            ctx.moveTo(-6, -30 + sitOff); ctx.lineTo(-6 + walkSw, -2);
            ctx.moveTo(6, -30 + sitOff); ctx.lineTo(6 - walkSw, -2);
            ctx.stroke();

            const bobY = (isMoving ? Math.abs(Math.sin(t * 10)) * -4 : 0) + sitOff;
            ctx.save(); ctx.translate(0, -58 + bobY);
            ctx.beginPath(); ctx.roundRect(-bodyW, -26, bodyW * 2, 52, bodyW); ctx.fillStyle = furCol; ctx.fill(); ctx.stroke();
            ctx.fillStyle = furLight; ctx.beginPath(); ctx.ellipse(0, 2, bodyW * 0.62, 16, 0, 0, Math.PI * 2); ctx.fill();

            // Paws / arms
            ctx.beginPath();
            ctx.moveTo(-bodyW + 4, -10); ctx.lineTo(-bodyW - 10, 6);
            ctx.moveTo(bodyW - 4, -10); ctx.lineTo(bodyW + 12 * facing, holdProp ? -6 : 6);
            ctx.stroke();
            if (holdProp === 'phone' || holdProp === 'mobile') {
                ctx.fillStyle = '#1e293b'; ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 1.6;
                ctx.fillRect(bodyW + 8 * facing, -14, 9, 15); ctx.strokeRect(bodyW + 8 * facing, -14, 9, 15);
            } else if (holdProp === 'paper' || holdProp === 'resume') {
                ctx.fillStyle = '#ffffff'; ctx.fillRect(bodyW + 7 * facing, -12, 13, 16); ctx.strokeRect(bodyW + 7 * facing, -12, 13, 16);
            }
            ctx.restore();

            ctx.save(); ctx.translate(0, -106 + bobY);
            if (sp === 'lion') {
                ctx.fillStyle = '#92400e'; ctx.strokeStyle = outlineCol; ctx.lineWidth = 2;
                ctx.beginPath(); ctx.arc(0, 0, headR + 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            }
            if (sp === 'monkey' || sp === 'bear' || sp === 'lion') {
                ctx.fillStyle = furCol; ctx.strokeStyle = outlineCol; ctx.lineWidth = 2;
                ctx.beginPath(); ctx.arc(-headR - 2, -2, 7, 0, Math.PI * 2); ctx.arc(headR + 2, -2, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
                ctx.fillStyle = furLight; ctx.beginPath(); ctx.arc(-headR - 2, -2, 3.6, 0, Math.PI * 2); ctx.arc(headR + 2, -2, 3.6, 0, Math.PI * 2); ctx.fill();
            } else {
                ctx.fillStyle = furCol; ctx.strokeStyle = outlineCol; ctx.lineWidth = 2;
                ctx.beginPath(); ctx.moveTo(-headR + 4, -headR + 4); ctx.lineTo(-headR, -headR - 11); ctx.lineTo(-4, -headR + 1); ctx.closePath(); ctx.fill(); ctx.stroke();
                ctx.beginPath(); ctx.moveTo(headR - 4, -headR + 4); ctx.lineTo(headR, -headR - 11); ctx.lineTo(4, -headR + 1); ctx.closePath(); ctx.fill(); ctx.stroke();
            }
            ctx.beginPath(); ctx.arc(0, 0, headR, 0, Math.PI * 2); ctx.fillStyle = furCol; ctx.fill(); ctx.stroke();
            ctx.fillStyle = furLight;
            ctx.beginPath(); ctx.arc(-5, -2, 7.5, 0, Math.PI * 2); ctx.arc(5, -2, 7.5, 0, Math.PI * 2); ctx.fill();
            ctx.beginPath(); ctx.ellipse(0, 8, 12, 8.5, 0, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = '#ffffff'; ctx.strokeStyle = outlineCol; ctx.lineWidth = 1.6;
            ctx.beginPath(); ctx.arc(-5 + facing, -2, 4.2, 0, Math.PI * 2); ctx.arc(5 + facing, -2, 4.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            ctx.fillStyle = '#090d16'; ctx.beginPath(); ctx.arc(-5 + facing, -2, 2, 0, Math.PI * 2); ctx.arc(5 + facing, -2, 2, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = '#14100c'; ctx.beginPath(); ctx.ellipse(0, 5, 4, 2.5, 0, 0, Math.PI * 2); ctx.fill();
            ctx.beginPath();
            if (emotion === 'sad' || emotion === 'crying') ctx.arc(0, 14, 5, Math.PI * 1.15, Math.PI * 1.85);
            else ctx.arc(0, 10, 5, Math.PI * 0.15, Math.PI * 0.85);
            ctx.stroke();
            ctx.restore(); ctx.restore();
        }
        function drawCharacter(ctx, idObj, opts, t = 0) {
            const safeChar = resolveCharProfile(idObj);
            if ((opts && opts.style === '3d_clay') || safeChar.is3dClay || safeChar.hasVeil || safeChar.hasGhagra || safeChar.wideEyes) {
                draw3DClayCharacter(ctx, safeChar, opts, t);
                return;
            }
            if (safeChar.species && safeChar.species !== 'human') {
                drawAnimal(ctx, safeChar, opts, t);
                return;
            }
            const {
                x = 180, y = 450, facing = 1, scale = 1.0,
                pose = 'idle', emotion = 'happy',
                isSleeping = false, holdBag = false, holdRose = false,
                holdProp = null, activeAction = true, sitting = false,
                seatedBehindDesk = false, deskTopY = 380
            } = opts || {};

            const bodyW = safeChar.bodyW || 18;
            const headR = safeChar.headR || 22;
            const outlineCol = safeChar.outline || '#14100c';

            if (!seatedBehindDesk) {
                ctx.fillStyle = 'rgba(15, 23, 42, 0.28)';
                ctx.beginPath(); ctx.ellipse(x, y, (bodyW + 3) * scale, 5.5 * scale, 0, 0, Math.PI * 2); ctx.fill();
            }

            ctx.save();
            ctx.translate(x, y);
            ctx.scale(scale, scale);

            if (seatedBehindDesk) {
                const maxLocalY = (deskTopY - y) / (scale || 1);
                ctx.beginPath();
                ctx.rect(-140, -240, 280, maxLocalY + 240);
                ctx.clip();
            }

            const isMoving = (pose === 'walk' || pose === 'run') && activeAction;
            const speedMul = pose === 'run' ? 16 : 9;
            const walkSwing = isMoving ? Math.sin(t * speedMul) * (pose === 'run' ? 11 : 7) : 0;
            const sitOffset = (sitting || seatedBehindDesk) ? 18 : 0;

            ctx.strokeStyle = outlineCol; ctx.lineWidth = 2.4; ctx.lineCap = 'round';
            if (sitting || seatedBehindDesk) {
                ctx.beginPath();
                ctx.moveTo(-6, -30 + sitOffset); ctx.lineTo(facing * 12, -26 + sitOffset); ctx.lineTo(facing * 14, -4);
                ctx.moveTo(6, -30 + sitOffset); ctx.lineTo(facing * 18, -26 + sitOffset); ctx.lineTo(facing * 20, -4);
                ctx.stroke();
            } else {
                ctx.beginPath();
                ctx.moveTo(-6, -32); ctx.lineTo(-6 + walkSwing, -2);
                ctx.moveTo(6, -32); ctx.lineTo(6 - walkSwing, -2);
                ctx.stroke();
                ctx.fillStyle = safeChar.sandal || '#334155';
                ctx.beginPath();
                ctx.ellipse(-6 + walkSwing + facing * 2, -1.5, 5.5, 2.5, 0, 0, Math.PI * 2);
                ctx.ellipse(6 - walkSwing + facing * 2, -1.5, 5.5, 2.5, 0, 0, Math.PI * 2);
                ctx.fill();
            }

            const isSpeaking = Boolean(opts && opts.isSpeaking);
            ctx.save();
            const bobY = (isMoving ? Math.abs(Math.sin(t * speedMul)) * (pose === 'run' ? -5 : -3) : 0) + sitOffset;

            // Connected neck behind head & shirt collar (root coords relative to feet)
            ctx.fillStyle = safeChar.skinShade || safeChar.skin || '#dc995d';
            ctx.strokeStyle = outlineCol;
            ctx.lineWidth = 2.0;
            ctx.beginPath();
            ctx.roundRect(-5.5, -94 + bobY, 11, 14, 4);
            ctx.fill();
            ctx.stroke();

            // Optional back long hair behind shoulders/head
            if (safeChar.hasLongHair) {
                ctx.fillStyle = safeChar.hair || '#1a1412';
                ctx.strokeStyle = outlineCol;
                ctx.lineWidth = 2.0;
                ctx.beginPath();
                ctx.roundRect(-headR - 2, -112 + bobY, (headR + 2) * 2, 42, 12);
                ctx.fill();
                ctx.stroke();
            }

            ctx.translate(0, -60 + bobY);

            ctx.beginPath(); ctx.roundRect(-bodyW, -28, bodyW * 2, 56, bodyW);
            ctx.fillStyle = safeChar.top || '#facc15'; ctx.fill();
            ctx.save(); ctx.clip();
            ctx.fillStyle = safeChar.topShade || safeChar.top || '#eab308'; ctx.fillRect(6, -28, bodyW, 56);
            if (safeChar.apronWear) {
                ctx.fillStyle = safeChar.apron || '#f8fafc'; ctx.fillRect(-bodyW * 0.72, -12, bodyW * 1.44, 30);
                ctx.strokeStyle = '#cbd5e1'; ctx.lineWidth = 1.4; ctx.strokeRect(-bodyW * 0.72, -12, bodyW * 1.44, 30);
            }
            if (safeChar.hasDoctorCoat) {
                ctx.fillStyle = '#f8fafc'; ctx.fillRect(-bodyW, -28, bodyW * 2, 56);
                ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 1.4;
                ctx.beginPath(); ctx.moveTo(0, -24); ctx.lineTo(0, 26); ctx.stroke();
            }
            if (safeChar.hasLawyerRobe) {
                ctx.fillStyle = '#0f172a'; ctx.fillRect(-bodyW, -28, bodyW * 2, 56);
                ctx.fillStyle = '#ffffff'; ctx.fillRect(-5, -26, 4, 14); ctx.fillRect(1, -26, 4, 14);
            }
            if (safeChar.hasSafetyVest) {
                ctx.fillStyle = '#facc15'; ctx.fillRect(-bodyW + 2, -24, (bodyW - 2) * 2, 42);
                ctx.fillStyle = '#e2e8f0'; ctx.fillRect(-bodyW + 2, -2, (bodyW - 2) * 2, 6);
            }
            if (safeChar.hasSaree) {
                ctx.fillStyle = safeChar.hem || '#facc15';
                ctx.beginPath();
                ctx.moveTo(-bodyW - 2, -22);
                ctx.lineTo(bodyW + 2, 18);
                ctx.lineTo(bodyW + 2, 28);
                ctx.lineTo(-bodyW - 2, -8);
                ctx.closePath();
                ctx.fill();
            }
            ctx.fillStyle = safeChar.hem || '#1e293b'; ctx.fillRect(-bodyW - 2, 16, bodyW * 2 + 4, 14);
            ctx.restore();

            ctx.strokeStyle = outlineCol; ctx.lineWidth = 2.4;
            ctx.beginPath(); ctx.roundRect(-bodyW, -28, bodyW * 2, 56, bodyW); ctx.stroke();

            if (safeChar.hasHoodie) {
                ctx.fillStyle = safeChar.topShade || '#334155';
                ctx.strokeStyle = outlineCol; ctx.lineWidth = 2.0;
                ctx.beginPath(); ctx.ellipse(0, -25, 13, 6, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
                ctx.beginPath(); ctx.moveTo(-4, -21); ctx.lineTo(-4, -9); ctx.moveTo(4, -21); ctx.lineTo(4, -9); ctx.stroke();
            } else {
                ctx.fillStyle = '#f8fafc';
                ctx.beginPath(); ctx.moveTo(-6, -27); ctx.lineTo(0, -19); ctx.lineTo(6, -27); ctx.closePath(); ctx.fill(); ctx.stroke();
                if (safeChar.hasTie || safeChar.hasSuitTie) {
                    ctx.fillStyle = '#dc2626';
                    ctx.beginPath(); ctx.moveTo(-3, -19); ctx.lineTo(3, -19); ctx.lineTo(4, 2); ctx.lineTo(0, 8); ctx.lineTo(-4, 2); ctx.closePath(); ctx.fill(); ctx.stroke();
                }
            }
            if (safeChar.hasStethoscope) {
                ctx.strokeStyle = '#334155'; ctx.lineWidth = 2.2;
                ctx.beginPath(); ctx.arc(0, -18, 10, 0.1 * Math.PI, 0.9 * Math.PI); ctx.stroke();
                ctx.fillStyle = '#94a3b8'; ctx.beginPath(); ctx.arc(9, -7, 3.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            }

            // Connected shoulders, arms & hand palms
            const shL = -bodyW + 2, shR = bodyW - 2, shY = -18;
            let lhX = -11, lhY = 14, rhX = 11, rhY = 14;
            ctx.strokeStyle = outlineCol; ctx.lineWidth = 3.0; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
            if (pose === 'chakuSaw') {
                const sawMove = activeAction ? Math.sin(t * 22) * 5 : 0;
                lhX = 14 + sawMove; lhY = -16; rhX = 16 + sawMove; rhY = -14;
                ctx.beginPath(); ctx.moveTo(shL, shY); ctx.lineTo(lhX, lhY); ctx.moveTo(shR, shY); ctx.lineTo(rhX, rhY); ctx.stroke();
                drawChakuKnife(ctx, 20 + sawMove, -15, activeAction ? -0.1 : -0.65, 1.0);
            } else if (pose === 'kulhadiChop') {
                const chopAng = activeAction ? lerp(-0.4, 0.85, Math.abs(Math.sin(t * 5))) : -0.35;
                lhX = 14; lhY = -14; rhX = 16; rhY = -12;
                ctx.beginPath(); ctx.moveTo(shL, shY); ctx.lineTo(lhX, lhY); ctx.moveTo(shR, shY); ctx.lineTo(rhX, rhY); ctx.stroke();
                drawKulhadiAxe(ctx, 18, -12, chopAng, 1.0);
            } else if (pose === 'waveBye') {
                const wave = Math.sin(t * 16) * 6;
                lhX = -24; lhY = -34 + wave; rhX = shR + 5; rhY = 12;
                ctx.beginPath(); ctx.moveTo(shL, shY); ctx.lineTo(lhX, lhY); ctx.moveTo(shR, shY); ctx.lineTo(rhX, rhY); ctx.stroke();
            } else if (pose === 'cheer') {
                const pump = Math.sin(t * 12) * 4;
                lhX = -22; lhY = -36 + pump; rhX = 22; rhY = -36 - pump;
                ctx.beginPath(); ctx.moveTo(shL, shY); ctx.lineTo(lhX, lhY); ctx.moveTo(shR, shY); ctx.lineTo(rhX, rhY); ctx.stroke();
            } else if (pose === 'point') {
                lhX = shL - 2; lhY = 14; rhX = 28 * facing; rhY = -15;
                ctx.beginPath(); ctx.moveTo(shL, shY); ctx.quadraticCurveTo(shL - 4, 2, lhX, lhY); ctx.moveTo(shR, shY); ctx.lineTo(rhX, rhY); ctx.stroke();
            } else if (pose === 'think') {
                lhX = shL - 1; lhY = 13; rhX = 14; rhY = -26;
                ctx.beginPath(); ctx.moveTo(shL, shY); ctx.quadraticCurveTo(shL - 4, 2, lhX, lhY); ctx.moveTo(shR, shY); ctx.lineTo(18, -8); ctx.lineTo(rhX, rhY); ctx.stroke();
            } else if (pose === 'run') {
                const armSw = Math.sin(t * 16) * 10;
                lhX = -18 + armSw; lhY = 6; rhX = 20 - armSw; rhY = 4;
                ctx.beginPath(); ctx.moveTo(shL, shY); ctx.lineTo(lhX, lhY); ctx.moveTo(shR, shY); ctx.lineTo(rhX, rhY); ctx.stroke();
            } else {
                lhX = -shR + 2; lhY = 13; rhX = shR - 2; rhY = 13;
                ctx.beginPath(); ctx.moveTo(shL, shY); ctx.quadraticCurveTo(shL - 5, 0, lhX, lhY); ctx.moveTo(shR, shY); ctx.quadraticCurveTo(shR + 5, 0, rhX, rhY); ctx.stroke();
            }
            ctx.fillStyle = safeChar.skin || '#f2b880';
            ctx.strokeStyle = outlineCol; ctx.lineWidth = 1.6;
            ctx.beginPath(); ctx.arc(lhX, lhY, 3.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            ctx.beginPath(); ctx.arc(rhX, rhY, 3.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();

            if (holdBag) {
                ctx.fillStyle = '#facc15'; ctx.strokeStyle = '#090d16'; ctx.lineWidth = 2; ctx.fillRect(10, 4, 14, 16); ctx.strokeRect(10, 4, 14, 16);
            }
            if (holdRose) {
                ctx.strokeStyle = '#15803d'; ctx.lineWidth = 2.4; ctx.beginPath(); ctx.moveTo(12, 4); ctx.lineTo(24, -18); ctx.stroke();
                ctx.fillStyle = '#dc2626'; ctx.beginPath(); ctx.arc(25, -21, 6, 0, Math.PI * 2); ctx.fill();
            }
            if (holdProp === 'lamp') {
                ctx.fillStyle = '#d97706'; ctx.strokeStyle = '#090d16'; ctx.lineWidth = 1.8; ctx.beginPath(); ctx.ellipse(18, 6, 9, 5, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
                ctx.fillStyle = '#fef08a'; ctx.beginPath(); ctx.arc(18, -2, 5 + Math.sin(t * 14) * 1.2, 0, Math.PI * 2); ctx.fill();
            } else if (holdProp === 'coin') {
                ctx.fillStyle = '#facc15'; ctx.strokeStyle = '#92400e'; ctx.lineWidth = 1.8; ctx.beginPath(); ctx.arc(18, 4, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            } else if (holdProp === 'book') {
                ctx.fillStyle = '#2563eb'; ctx.strokeStyle = '#090d16'; ctx.lineWidth = 1.8; ctx.fillRect(10, -2, 14, 16); ctx.strokeRect(10, -2, 14, 16);
            } else if (holdProp === 'phone' || holdProp === 'mobile') {
                ctx.fillStyle = '#1e293b'; ctx.strokeStyle = '#38bdf8'; ctx.lineWidth = 1.6; ctx.fillRect(13 * facing, -10, 9, 15); ctx.strokeRect(13 * facing, -10, 9, 15);
            } else if (holdProp === 'paper' || holdProp === 'resume') {
                ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#090d16'; ctx.lineWidth = 1.8; ctx.fillRect(12 * facing, -10, 14, 18); ctx.strokeRect(12 * facing, -10, 14, 18);
            } else if (holdProp === 'cup' || holdProp === 'chai') {
                ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#090d16'; ctx.lineWidth = 1.8; ctx.fillRect(rhX - 4, rhY - 8, 10, 11); ctx.strokeRect(rhX - 4, rhY - 8, 10, 11);
                ctx.fillStyle = '#b45309'; ctx.fillRect(rhX - 3, rhY - 7, 8, 3);
            } else if (holdProp === 'stick') {
                ctx.strokeStyle = '#78350f'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(14, -14); ctx.lineTo(18, 56); ctx.stroke();
            }
            ctx.restore();

            ctx.save();
            ctx.translate(0, -112 + bobY);
            if (safeChar.hasBun) {
                ctx.fillStyle = safeChar.hair || '#1a1412'; ctx.strokeStyle = outlineCol; ctx.lineWidth = 2.2;
                ctx.beginPath(); ctx.arc(-18, -6, 8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            }
            ctx.beginPath(); ctx.arc(0, 0, headR, 0, Math.PI * 2); ctx.fillStyle = safeChar.skin || '#f2b880'; ctx.fill();
            ctx.save(); ctx.clip();
            ctx.fillStyle = safeChar.skinShade || safeChar.skin || '#dc995d'; ctx.fillRect(8, -25, 18, 52);
            ctx.fillStyle = safeChar.hair || '#1a1412'; ctx.beginPath(); ctx.ellipse(0, -17, headR + 2, 10.5, 0, 0, Math.PI * 2); ctx.fill();
            if (safeChar.hasHeadband) {
                ctx.fillStyle = '#ef4444'; ctx.fillRect(-headR - 2, -13, headR * 2 + 4, 4.5);
            }
            ctx.restore();

            ctx.strokeStyle = outlineCol; ctx.lineWidth = 2.4;
            ctx.beginPath(); ctx.arc(0, 0, headR, 0, Math.PI * 2); ctx.stroke();

            // Headgear strictly above brow line (y <= -headR + 3)
            if (safeChar.hasCrown) {
                ctx.fillStyle = '#facc15'; ctx.strokeStyle = '#090d16'; ctx.lineWidth = 1.8;
                ctx.beginPath(); ctx.moveTo(-14, -headR + 3); ctx.lineTo(-10, -headR - 12); ctx.lineTo(0, -headR - 4); ctx.lineTo(10, -headR - 12); ctx.lineTo(14, -headR + 3); ctx.closePath(); ctx.fill(); ctx.stroke();
            } else if (safeChar.hasTurban) {
                ctx.fillStyle = safeChar.hem || '#dc2626'; ctx.strokeStyle = '#090d16'; ctx.lineWidth = 1.8;
                ctx.beginPath(); ctx.ellipse(0, -headR + 2, headR + 3, 9, 0, Math.PI, 0); ctx.fill(); ctx.stroke();
                ctx.beginPath(); ctx.ellipse(-3, -headR - 3, 14, 7, -0.15, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
                ctx.beginPath(); ctx.ellipse(5, -headR - 4, 12, 6, 0.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
                ctx.fillStyle = '#facc15'; ctx.beginPath(); ctx.arc(0, -headR - 8, 3, 0, Math.PI * 2); ctx.fill();
            } else if (safeChar.hasChefHat) {
                ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#090d16'; ctx.lineWidth = 1.8;
                ctx.fillRect(-15, -headR - 10, 30, 12); ctx.strokeRect(-15, -headR - 10, 30, 12);
                ctx.beginPath(); ctx.arc(-8, -headR - 12, 9, 0, Math.PI * 2); ctx.arc(8, -headR - 12, 9, 0, Math.PI * 2); ctx.arc(0, -headR - 16, 10, 0, Math.PI * 2); ctx.fill();
            } else if (safeChar.hasHardHat) {
                ctx.fillStyle = '#facc15'; ctx.strokeStyle = '#090d16'; ctx.lineWidth = 1.8;
                ctx.beginPath(); ctx.arc(0, -headR + 2, headR + 2, Math.PI, 0); ctx.closePath(); ctx.fill(); ctx.stroke();
            } else if (safeChar.hasPoliceCap) {
                ctx.fillStyle = '#78350f'; ctx.strokeStyle = '#090d16'; ctx.lineWidth = 1.8;
                ctx.beginPath(); ctx.roundRect(-headR, -headR - 13, headR * 2, 14, 4); ctx.fill(); ctx.stroke();
                ctx.fillStyle = '#0f172a'; ctx.fillRect(-headR - 2, -headR - 1, headR * 2 + 4, 4);
            } else if (safeChar.hasNurseCap) {
                ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#090d16'; ctx.lineWidth = 1.8;
                ctx.fillRect(-13, -headR - 11, 26, 12); ctx.strokeRect(-13, -headR - 11, 26, 12);
                ctx.fillStyle = '#ef4444'; ctx.fillRect(-2, -headR - 9, 4, 8); ctx.fillRect(-4, -headR - 7, 8, 4);
            } else if (safeChar.hasHat) {
                ctx.fillStyle = '#92400e'; ctx.strokeStyle = '#090d16'; ctx.lineWidth = 1.8;
                ctx.beginPath(); ctx.roundRect(-headR - 3, -headR - 1, headR * 2 + 6, 4.5, 2); ctx.fill(); ctx.stroke();
                ctx.beginPath(); ctx.roundRect(-13, -headR - 13, 26, 13, 4); ctx.fill(); ctx.stroke();
            }
            if (safeChar.hasHeadphones) {
                ctx.strokeStyle = '#1e293b'; ctx.lineWidth = 3.2;
                ctx.beginPath(); ctx.arc(0, -2, headR + 3, Math.PI * 1.05, Math.PI * 1.95); ctx.stroke();
                ctx.fillStyle = '#38bdf8'; ctx.strokeStyle = '#090d16'; ctx.lineWidth = 1.6;
                ctx.beginPath(); ctx.roundRect(-headR - 6, -7, 6, 13, 3); ctx.fill(); ctx.stroke();
                ctx.beginPath(); ctx.roundRect(headR, -7, 6, 13, 3); ctx.fill(); ctx.stroke();
            }

            if (emotion === 'crying') {
                ctx.fillStyle = '#38bdf8'; const drop = (t * 28) % 14;
                ctx.beginPath(); ctx.arc(-6, 4 + drop, 2.5, 0, Math.PI * 2); ctx.arc(6, 4 + drop, 2.5, 0, Math.PI * 2); ctx.fill();
            }

            const gazeX = facing * 1.5;
            // Expressive eyebrows above eyes
            ctx.strokeStyle = safeChar.hair || '#1a1412'; ctx.lineWidth = 2.0; ctx.lineCap = 'round';
            const browTilt = (emotion === 'angry') ? 2.5 : ((emotion === 'sad' || emotion === 'crying' || emotion === 'worried') ? -2 : 0);
            ctx.beginPath();
            ctx.moveTo(-10 + gazeX, -9 - browTilt * 0.5); ctx.lineTo(-3 + gazeX, -9 + browTilt);
            ctx.moveTo(3 + gazeX, -9 + browTilt); ctx.lineTo(10 + gazeX, -9 - browTilt * 0.5);
            ctx.stroke();

            if (isSleeping) {
                ctx.strokeStyle = outlineCol; ctx.lineWidth = 2.0;
                ctx.beginPath(); ctx.arc(-6, -2, 4, Math.PI, 0); ctx.stroke();
                ctx.beginPath(); ctx.arc(6, -2, 4, Math.PI, 0); ctx.stroke();
            } else {
                const eyeR = (emotion === 'shocked' || emotion === 'surprised') ? 5.6 : 4.8;
                ctx.fillStyle = '#ffffff'; ctx.strokeStyle = outlineCol; ctx.lineWidth = 1.8;
                ctx.beginPath(); ctx.arc(-6.5 + gazeX, -2, eyeR, 0, Math.PI * 2); ctx.arc(6.5 + gazeX, -2, eyeR, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
                ctx.fillStyle = '#090d16';
                const pupR = (emotion === 'shocked' || emotion === 'surprised') ? 1.8 : 2.2;
                ctx.beginPath(); ctx.arc(-6.5 + gazeX, -2, pupR, 0, Math.PI * 2); ctx.arc(6.5 + gazeX, -2, pupR, 0, Math.PI * 2); ctx.fill();
            }

            if (safeChar.hasSunglasses) {
                ctx.fillStyle = '#090d16'; ctx.strokeStyle = '#cbd5e1'; ctx.lineWidth = 1.5;
                ctx.fillRect(-13 + gazeX, -6, 11, 7); ctx.strokeRect(-13 + gazeX, -6, 11, 7);
                ctx.fillRect(2 + gazeX, -6, 11, 7); ctx.strokeRect(2 + gazeX, -6, 11, 7);
            } else if (safeChar.hasGlasses) {
                ctx.strokeStyle = '#1e293b'; ctx.lineWidth = 1.6;
                ctx.fillStyle = 'rgba(186, 230, 253, 0.22)';
                ctx.beginPath(); ctx.arc(-6.5 + gazeX, -2, 6.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
                ctx.beginPath(); ctx.arc(6.5 + gazeX, -2, 6.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
                ctx.beginPath(); ctx.moveTo(-0.5 + gazeX, -2); ctx.lineTo(0.5 + gazeX, -2); ctx.stroke();
            }

            // Moustache strictly ABOVE upper lip (y = 3..7)
            if (safeChar.moustache) {
                ctx.fillStyle = '#18181b';
                ctx.beginPath();
                ctx.moveTo(gazeX, 3.5);
                ctx.quadraticCurveTo(gazeX - 8, 1.5, gazeX - 11, 6.5);
                ctx.quadraticCurveTo(gazeX - 4, 6.5, gazeX, 5);
                ctx.quadraticCurveTo(gazeX + 4, 6.5, gazeX + 11, 6.5);
                ctx.quadraticCurveTo(gazeX + 8, 1.5, gazeX, 3.5);
                ctx.fill();
            }
            if (safeChar.hasBeard) {
                ctx.fillStyle = safeChar.hair || '#e2e8f0';
                ctx.beginPath(); ctx.moveTo(-11, 10); ctx.quadraticCurveTo(0, 27, 11, 10); ctx.closePath(); ctx.fill(); ctx.stroke();
            }
            // Clean mouth strictly BELOW moustache (y = 10..15)
            ctx.strokeStyle = outlineCol; ctx.lineWidth = 2.0;
            if (isSpeaking && Math.sin(t * 18) > -0.1) {
                ctx.fillStyle = '#7f1d1d';
                ctx.beginPath(); ctx.ellipse(gazeX, 12, 4.2, 3.0 + Math.abs(Math.sin(t * 18)) * 1.4, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            } else if (emotion === 'shocked' || emotion === 'surprised') {
                ctx.fillStyle = '#7f1d1d';
                ctx.beginPath(); ctx.ellipse(gazeX, 12.5, 3.5, 4.5, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            } else if (emotion === 'sad' || emotion === 'crying' || emotion === 'worried' || emotion === 'angry') {
                ctx.beginPath(); ctx.arc(gazeX, 15.5, 5.2, Math.PI * 1.15, Math.PI * 1.85); ctx.stroke();
            } else {
                ctx.beginPath(); ctx.arc(gazeX, 10, 5.2, Math.PI * 0.15, Math.PI * 0.85); ctx.stroke();
            }

            ctx.restore();
            ctx.restore();
        }

        function drawRain(ctx, w = 360, h = 640, t = 0, intensity = 1) {
            const count = Math.min(90, Math.max(10, Math.round(38 * (intensity || 1))));
            ctx.save();
            ctx.strokeStyle = 'rgba(203, 213, 225, 0.34)';
            ctx.lineWidth = 1.1;
            ctx.lineCap = 'round';
            for (let i = 0; i < count; i++) {
                const seed = (i * 137.5) % 1;
                const sx = ((i * 53 + t * 95) % (w + 40)) - 20;
                const sy = ((i * 89 + t * (340 + seed * 120)) % (h + 40)) - 20;
                ctx.beginPath();
                ctx.moveTo(sx, sy);
                ctx.lineTo(sx - 3.5, sy + 14 + seed * 8);
                ctx.stroke();
            }
            ctx.restore();
        }

        function drawFog(ctx, w = 360, h = 640, t = 0, color = 'rgba(186, 200, 220, 0.16)', density = 1) {
            const layers = Math.min(6, Math.max(2, Math.round(4 * (density || 1))));
            ctx.save();
            for (let i = 0; i < layers; i++) {
                const cx = (w * 0.5) + Math.sin(t * 0.35 + i * 1.7) * (w * 0.28);
                const cy = h * (0.48 + i * 0.12);
                const rw = w * (0.65 + (i % 2) * 0.2);
                const rh = h * 0.14;
                const g = ctx.createRadialGradient(cx, cy, rh * 0.1, cx, cy, rw);
                g.addColorStop(0, color);
                g.addColorStop(1, 'rgba(15, 23, 42, 0)');
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.ellipse(cx, cy, rw, rh, 0, 0, Math.PI * 2);
                ctx.fill();
            }
            ctx.restore();
        }

        function drawLanternGlow(ctx, x, y, t = 0, scale = 1, color = '#fbbf24') {
            ctx.save();
            ctx.translate(x, y);
            ctx.scale(scale, scale);
            const flicker = 1 + Math.sin(t * 11) * 0.06 + Math.cos(t * 17) * 0.04;
            const rGlow = 56 * flicker;
            const g = ctx.createRadialGradient(0, 0, 2, 0, 0, rGlow);
            g.addColorStop(0, 'rgba(254, 240, 138, 0.85)');
            g.addColorStop(0.28, 'rgba(251, 191, 36, 0.38)');
            g.addColorStop(1, 'rgba(251, 191, 36, 0)');
            ctx.fillStyle = g;
            ctx.beginPath(); ctx.arc(0, 0, rGlow, 0, Math.PI * 2); ctx.fill();
            // 3D brass lantern cage
            ctx.fillStyle = '#78350f';
            ctx.beginPath(); ctx.roundRect(-10, -14, 20, 4, 2); ctx.roundRect(-9, 10, 18, 4, 2); ctx.fill();
            ctx.fillStyle = color;
            ctx.fillRect(-7, -10, 14, 20);
            ctx.fillStyle = '#fef9c3';
            ctx.beginPath(); ctx.arc(0, 0, 4.5 * flicker, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = '#451a03'; ctx.lineWidth = 1.6;
            ctx.strokeRect(-7, -10, 14, 20);
            ctx.restore();
        }

        function drawFootprints(ctx, x1, y1, x2, y2, count = 6, progress = 1) {
            const total = Math.max(1, Math.floor(count * clamp(progress, 0, 1)));
            const ang = Math.atan2(y2 - y1, x2 - x1);
            ctx.save();
            ctx.fillStyle = 'rgba(15, 23, 42, 0.62)';
            for (let i = 0; i < total; i++) {
                const u = count <= 1 ? 0.5 : i / (count - 1);
                const px = lerp(x1, x2, u);
                const py = lerp(y1, y2, u) + (i % 2 === 0 ? -4 : 4);
                ctx.save();
                ctx.translate(px, py);
                ctx.rotate(ang);
                ctx.beginPath();
                ctx.ellipse(0, 0, 6.5, 3.0, 0, 0, Math.PI * 2);
                ctx.fill();
                ctx.restore();
            }
            ctx.restore();
        }

        function drawVignette(ctx, w = 360, h = 640, strength = 0.58, color = 'rgba(2, 6, 23, 0.88)') {
            ctx.save();
            const g = ctx.createRadialGradient(w * 0.5, h * 0.45, w * 0.25, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
            g.addColorStop(0, 'rgba(0, 0, 0, 0)');
            g.addColorStop(clamp(1 - strength, 0.15, 0.85), 'rgba(0, 0, 0, 0.18)');
            g.addColorStop(1, color);
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, w, h);
            ctx.restore();
        }

        function draw3DHaveliCourtyard(ctx, t = 0, opts = {}) {
            const w = (opts && opts.w) || 360;
            const h = (opts && opts.h) || 640;
            ctx.save();
            // Weathered evening brick backdrop
            const wallG = ctx.createLinearGradient(0, 0, 0, h);
            wallG.addColorStop(0, '#3d2825');
            wallG.addColorStop(0.62, '#5c3c36');
            wallG.addColorStop(1, '#1e293b');
            ctx.fillStyle = wallG;
            ctx.fillRect(0, 0, w, h);

            // Subtle masonry blocks & dark mortar texture
            ctx.fillStyle = 'rgba(20, 12, 10, 0.22)';
            for (let row = 0; row < 12; row++) {
                const by = 40 + row * 34;
                const off = (row % 2) * 24;
                for (let bx = -20 + off; bx < w; bx += 54) {
                    ctx.fillRect(bx, by, 48, 28);
                }
            }

            // Stone courtyard lower dado & floor
            const dadoY = Math.round(h * 0.62);
            const stoneG = ctx.createLinearGradient(0, dadoY, 0, h);
            stoneG.addColorStop(0, '#273b42');
            stoneG.addColorStop(0.45, '#19262b');
            stoneG.addColorStop(1, '#090d16');
            ctx.fillStyle = stoneG;
            ctx.fillRect(0, dadoY, w, h - dadoY);
            ctx.fillStyle = '#0f172a';
            ctx.fillRect(0, dadoY - 4, w, 6);

            // Left & right dark slatted windows
            const winPositions = [18, w - 88];
            winPositions.forEach(wx => {
                ctx.fillStyle = '#0f172a';
                ctx.fillRect(wx, 118, 70, 196);
                ctx.fillStyle = '#1e2d35';
                for (let s = 0; s < 5; s++) {
                    ctx.fillRect(wx + 5 + s * 13, 126, 9, 180);
                }
                ctx.strokeStyle = '#090d16'; ctx.lineWidth = 3;
                ctx.strokeRect(wx, 118, 70, 196);
            });

            // Central tall blue double doorway opening to misty hall
            const doorW = 114, doorX = (w - doorW) * 0.5, doorY = 76, doorH = dadoY - doorY + 42;
            const mistG = ctx.createLinearGradient(doorX, doorY, doorX, doorY + doorH);
            mistG.addColorStop(0, '#475569');
            mistG.addColorStop(0.5, '#64748b');
            mistG.addColorStop(1, '#1e293b');
            ctx.fillStyle = mistG;
            ctx.fillRect(doorX, doorY, doorW, doorH);
            // Outer blue frame + hinged door leaves
            ctx.fillStyle = '#163d7a';
            ctx.fillRect(doorX - 10, doorY - 12, doorW + 20, 18);
            ctx.fillRect(doorX - 10, doorY, 22, doorH);
            ctx.fillRect(doorX + doorW - 12, doorY, 22, doorH);
            ctx.fillStyle = '#1d4ed8';
            ctx.fillRect(doorX + 8, doorY + 6, 16, doorH - 10);
            ctx.fillRect(doorX + doorW - 24, doorY + 6, 16, doorH - 10);

            // Warm glowing wall lanterns flanking the blue door
            drawLanternGlow(ctx, doorX - 24, 152, t, 0.85, '#f59e0b');
            drawLanternGlow(ctx, doorX + doorW + 24, 152, t + 1.2, 0.85, '#f59e0b');

            // Top eaves marigold garland (toran)
            ctx.fillStyle = '#140c0a';
            ctx.fillRect(0, 0, w, 46);
            const festoonColors = ['#d97706', '#7f1d1d', '#eab308', '#991b1b', '#f59e0b'];
            for (let gx = 10; gx < w; gx += 18) {
                const sag = Math.sin((gx / w) * Math.PI * 3) * 14 + 34;
                ctx.fillStyle = festoonColors[Math.floor(gx / 18) % festoonColors.length];
                ctx.beginPath(); ctx.arc(gx, sag, 7.5, 0, Math.PI * 2); ctx.fill();
            }

            if (opts && opts.rain !== false) drawRain(ctx, w, h, t, 0.7);
            drawFog(ctx, w, h, t, 'rgba(148, 163, 184, 0.14)', 0.7);
            drawVignette(ctx, w, h, 0.48);
            ctx.restore();
        }

        function draw3DMistyNightForest(ctx, t = 0, opts = {}) {
            const w = (opts && opts.w) || 360;
            const h = (opts && opts.h) || 640;
            ctx.save();
            // Deep moonlit night indigo backdrop
            const skyG = ctx.createLinearGradient(0, 0, 0, h * 0.65);
            skyG.addColorStop(0, '#040b1a');
            skyG.addColorStop(0.55, '#0b1d3a');
            skyG.addColorStop(1, '#1e3a5f');
            ctx.fillStyle = skyG;
            ctx.fillRect(0, 0, w, h);

            // Distant dark forest trees & branches
            const trees = [
                { x: 46, bw: 20, lean: -14 },
                { x: 145, bw: 15, lean: 10 },
                { x: 256, bw: 18, lean: -8 },
                { x: 326, bw: 22, lean: 12 }
            ];
            trees.forEach(tr => {
                const tg = ctx.createLinearGradient(tr.x - 10, 0, tr.x + 12, 0);
                tg.addColorStop(0, '#0f172a');
                tg.addColorStop(0.6, '#1e293b');
                tg.addColorStop(1, '#334155');
                ctx.fillStyle = tg;
                ctx.beginPath();
                ctx.moveTo(tr.x - tr.bw * 0.5, h * 0.68);
                ctx.lineTo(tr.x + tr.lean - tr.bw * 0.35, 30);
                ctx.lineTo(tr.x + tr.lean + tr.bw * 0.35, 30);
                ctx.lineTo(tr.x + tr.bw * 0.5, h * 0.68);
                ctx.closePath();
                ctx.fill();
                // Dark canopy cloud top + slanted branch
                ctx.fillStyle = '#070f1d';
                ctx.beginPath(); ctx.ellipse(tr.x + tr.lean, 42, 68, 36, 0, 0, Math.PI * 2); ctx.fill();
                ctx.strokeStyle = '#1e293b'; ctx.lineWidth = 6;
                ctx.beginPath(); ctx.moveTo(tr.x + tr.lean * 0.5, 165); ctx.lineTo(tr.x + 42, 115); ctx.stroke();
            });

            // Snowy / ash grey ground plane
            const groundY = Math.round(h * 0.62);
            const groundG = ctx.createLinearGradient(0, groundY, 0, h);
            groundG.addColorStop(0, '#64748b');
            groundG.addColorStop(0.4, '#475569');
            groundG.addColorStop(1, '#1e293b');
            ctx.fillStyle = groundG;
            ctx.fillRect(0, groundY, w, h - groundY);

            // Soft mossy foreground rocks along tree line
            [28, 128, 224, 305].forEach(rx => {
                ctx.fillStyle = '#1e293b';
                ctx.beginPath(); ctx.ellipse(rx, groundY + 6, 28, 11, 0, 0, Math.PI * 2); ctx.fill();
            });

            if (opts && opts.footprints) {
                drawFootprints(ctx, 40, groundY + 75, 290, groundY + 95, 8, typeof opts.footprints === 'number' ? opts.footprints : 1);
            }
            if (opts && opts.rain !== false) drawRain(ctx, w, h, t, 0.9);
            drawFog(ctx, w, h, t, 'rgba(186, 210, 235, 0.16)', 1.1);
            drawVignette(ctx, w, h, 0.55);
            ctx.restore();
        }

        function draw3DClayCharacter(ctx, idObj, opts, t = 0) {
            const safeChar = resolveCharProfile(idObj);
            const {
                x = 180, y = 450, facing = 1, scale = 1.0,
                pose = 'idle', emotion = 'scared',
                isSleeping = false, holdProp = null, activeAction = true
            } = opts || {};

            const isMoving = (pose === 'walk' || pose === 'run') && activeAction;
            const speedMul = pose === 'run' ? 14 : 7.5;
            const walkSwing = isMoving ? Math.sin(t * speedMul) * (pose === 'run' ? 10 : 6.5) : 0;
            const bobY = isMoving ? Math.abs(Math.sin(t * speedMul)) * -3.5 : Math.sin(t * 2.2) * 1.2;
            const isSpeaking = Boolean(opts && opts.isSpeaking);
            const skin = safeChar.skin || '#d89b72';
            const top = safeChar.top || '#1d3b72';
            const veilCol = safeChar.veil || top;
            const trimCol = safeChar.trim || '#eab308';
            const hemCol = safeChar.hem || '#172554';
            const isVeiled = Boolean(safeChar.hasVeil || safeChar.hasGhagra);

            // Soft 3D ground contact shadow
            ctx.fillStyle = 'rgba(2, 6, 23, 0.52)';
            ctx.beginPath(); ctx.ellipse(x, y, 25 * scale, 6.5 * scale, 0, 0, Math.PI * 2); ctx.fill();

            ctx.save();
            ctx.translate(x, y);
            ctx.scale(scale, scale);

            if (isVeiled) {
                // 3D Pleated Ghagra Skirt (Screenshot 1 & 2)
                const sg = ctx.createLinearGradient(-28, -82 + bobY, 28, -2);
                sg.addColorStop(0, top);
                sg.addColorStop(0.55, veilCol);
                sg.addColorStop(1, '#090d16');
                ctx.fillStyle = sg;
                ctx.beginPath();
                ctx.moveTo(-14, -76 + bobY);
                ctx.quadraticCurveTo(-24, -40 + bobY, -32 + walkSwing * 0.4, -5);
                ctx.lineTo(32 + walkSwing * 0.4, -5);
                ctx.quadraticCurveTo(24, -40 + bobY, 14, -76 + bobY);
                ctx.closePath();
                ctx.fill();
                // Pleat shadow ridges
                ctx.strokeStyle = 'rgba(2, 6, 23, 0.38)';
                ctx.lineWidth = 1.6;
                for (let f = -20; f <= 20; f += 6.6) {
                    ctx.beginPath();
                    ctx.moveTo(f * 0.48, -74 + bobY);
                    ctx.lineTo(f * 1.32 + walkSwing * 0.35, -7);
                    ctx.stroke();
                }
                // Gold/maroon scalloped hem + subtle feet
                ctx.fillStyle = hemCol;
                ctx.fillRect(-31 + walkSwing * 0.4, -13, 62, 8);
                ctx.fillStyle = trimCol;
                ctx.fillRect(-31 + walkSwing * 0.4, -15, 62, 2.5);
                ctx.fillStyle = skin;
                ctx.beginPath();
                ctx.ellipse(-10 + walkSwing, -2, 6, 3, 0, 0, Math.PI * 2);
                ctx.ellipse(10 - walkSwing, -2, 6, 3, 0, 0, Math.PI * 2);
                ctx.fill();

                // 3D Sculpted torso blouse + puffy sleeves + gold wrist cuffs
                const tg = ctx.createRadialGradient(-6, -86 + bobY, 3, 0, -82 + bobY, 22);
                tg.addColorStop(0, veilCol); tg.addColorStop(0.7, top); tg.addColorStop(1, '#090d16');
                ctx.fillStyle = tg;
                ctx.beginPath(); ctx.roundRect(-18, -98 + bobY, 36, 28, 10); ctx.fill();
                const armWave = Math.sin(t * 2.5) * 2;
                ctx.strokeStyle = top; ctx.lineWidth = 8.5; ctx.lineCap = 'round';
                ctx.beginPath();
                ctx.moveTo(-17, -91 + bobY); ctx.lineTo(-24, -64 + bobY + armWave);
                ctx.moveTo(17, -91 + bobY); ctx.lineTo(24, -64 + bobY - armWave);
                ctx.stroke();
                ctx.strokeStyle = trimCol; ctx.lineWidth = 3.2;
                ctx.beginPath();
                ctx.moveTo(-26, -68 + bobY + armWave); ctx.lineTo(-21, -68 + bobY + armWave);
                ctx.moveTo(21, -68 + bobY - armWave); ctx.lineTo(26, -68 + bobY - armWave);
                ctx.stroke();
                ctx.fillStyle = skin;
                ctx.beginPath();
                ctx.arc(-24, -60 + bobY + armWave, 3.8, 0, Math.PI * 2);
                ctx.arc(24, -60 + bobY - armWave, 3.8, 0, Math.PI * 2);
                ctx.fill();

                // Neck cowl + draped 3D Ghoonghat head veil with striped trim
                const vg = ctx.createLinearGradient(-22, -138 + bobY, 22, -74 + bobY);
                vg.addColorStop(0, veilCol); vg.addColorStop(0.75, top); vg.addColorStop(1, '#090d16');
                ctx.fillStyle = vg;
                ctx.beginPath();
                ctx.moveTo(-18, -132 + bobY);
                ctx.quadraticCurveTo(0, -142 + bobY, 18, -132 + bobY);
                ctx.lineTo(27, -80 + bobY);
                ctx.lineTo(-27, -80 + bobY);
                ctx.closePath();
                ctx.fill();
                ctx.fillStyle = trimCol;
                ctx.fillRect(-26, -84 + bobY, 52, 3.5);
                // Draped neck folds
                ctx.fillStyle = top;
                ctx.beginPath(); ctx.roundRect(-13, -104 + bobY, 26, 22, 8); ctx.fill();
                ctx.strokeStyle = 'rgba(0,0,0,0.34)'; ctx.lineWidth = 1.6;
                ctx.beginPath();
                ctx.moveTo(-10, -96 + bobY); ctx.quadraticCurveTo(0, -91 + bobY, 10, -96 + bobY);
                ctx.moveTo(-11, -89 + bobY); ctx.quadraticCurveTo(0, -84 + bobY, 11, -89 + bobY);
                ctx.stroke();
            } else {
                // 3D Clay Male/Boy/Kaka/Kid volumetric torso & limbs (Screenshot 3)
                ctx.fillStyle = hemCol;
                ctx.fillRect(-11 + walkSwing * 0.4, -36, 9, 32);
                ctx.fillRect(2 - walkSwing * 0.4, -36, 9, 32);
                ctx.fillStyle = '#111827';
                ctx.beginPath();
                ctx.ellipse(-7 + walkSwing * 0.4, -2, 7.5, 3.5, 0, 0, Math.PI * 2);
                ctx.ellipse(7 - walkSwing * 0.4, -2, 7.5, 3.5, 0, 0, Math.PI * 2);
                ctx.fill();

                const bg = ctx.createRadialGradient(-7, -72 + bobY, 4, 0, -64 + bobY, 32);
                bg.addColorStop(0, top); bg.addColorStop(0.75, safeChar.topShade || top); bg.addColorStop(1, '#090d16');
                ctx.fillStyle = bg;
                ctx.beginPath(); ctx.roundRect(-20, -92 + bobY, 40, 58, 12); ctx.fill();
                // Sculpted collar rim
                ctx.fillStyle = top;
                ctx.beginPath(); ctx.ellipse(0, -91 + bobY, 13, 5, 0, 0, Math.PI * 2); ctx.fill();
                ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 1.4; ctx.stroke();

                ctx.strokeStyle = top; ctx.lineWidth = 8.5; ctx.lineCap = 'round';
                const rArmY = (holdProp === 'lantern' || pose === 'point') ? -74 + bobY : -46 + bobY;
                const rArmX = (holdProp === 'lantern' || pose === 'point') ? 27 * facing : 26;
                ctx.beginPath();
                ctx.moveTo(-19, -82 + bobY); ctx.lineTo(-26, -46 + bobY);
                ctx.moveTo(19, -82 + bobY); ctx.lineTo(rArmX, rArmY);
                ctx.stroke();
                ctx.fillStyle = skin;
                ctx.beginPath();
                ctx.arc(-26, -44 + bobY, 4, 0, Math.PI * 2);
                ctx.arc(rArmX, rArmY, 4, 0, Math.PI * 2);
                ctx.fill();
                if (holdProp === 'lantern' || safeChar.hasLantern) {
                    drawLanternGlow(ctx, rArmX, rArmY + 14, t, 0.75);
                } else if (holdProp === 'chaku') {
                    drawChakuKnife(ctx, rArmX, rArmY, -0.35, 0.9);
                }
            }

            // 3D Sculpted Clay Head + Wide Haunted Eyes + Mouth (Screenshots 1 & 3)
            const hy = isVeiled ? (-116 + bobY) : (-114 + bobY);
            ctx.save();
            ctx.translate(0, hy);
            const neckG = ctx.createLinearGradient(-6, 10, 6, 26);
            neckG.addColorStop(0, skin); neckG.addColorStop(1, '#57331c');
            ctx.fillStyle = neckG;
            ctx.fillRect(-6, 12, 12, 12);

            const hg = ctx.createRadialGradient(-6, -6, 3, 0, 0, 24);
            hg.addColorStop(0, skin);
            hg.addColorStop(0.74, skin);
            hg.addColorStop(1, '#3b2113');
            ctx.fillStyle = hg;
            ctx.beginPath(); ctx.ellipse(0, 0, 18.5, 22, 0, 0, Math.PI * 2); ctx.fill();
            // Subtle cool moon rim highlight on left/right cheek
            ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)'; ctx.lineWidth = 1.6;
            ctx.beginPath(); ctx.arc(0, 0, 18, -Math.PI * 0.4, Math.PI * 0.4); ctx.stroke();

            if (!isVeiled) {
                ctx.fillStyle = safeChar.hair || '#1c1917';
                ctx.beginPath(); ctx.ellipse(0, -18, 19, 8.5, 0, 0, Math.PI * 2); ctx.fill();
                // Textured curly/clay hair flecks
                ctx.fillStyle = '#090d16';
                for (let hx = -14; hx <= 14; hx += 7) {
                    ctx.beginPath(); ctx.arc(hx, -20, 4.2, 0, Math.PI * 2); ctx.fill();
                }
            } else {
                // Dark veil inner frame shadow around face
                ctx.strokeStyle = veilCol; ctx.lineWidth = 4.5;
                ctx.beginPath(); ctx.arc(0, -2, 19.5, Math.PI * 1.05, Math.PI * 1.95); ctx.stroke();
                ctx.fillStyle = trimCol; ctx.fillRect(-15, -20, 30, 3);
            }

            const gazeX = facing * 1.6;
            // Sculpted 3D nose bridge & tip
            ctx.fillStyle = 'rgba(40, 18, 8, 0.28)';
            ctx.beginPath(); ctx.ellipse(gazeX + 0.8, 3, 2.8, 5.2, 0, 0, Math.PI * 2); ctx.fill();

            // Expressive arched clay eyebrows
            ctx.strokeStyle = safeChar.hair || '#14100c';
            ctx.lineWidth = 2.6;
            ctx.lineCap = 'round';
            const browRaise = (emotion === 'scared' || emotion === 'shocked' || emotion === 'surprised') ? -2.2 : 0;
            ctx.beginPath();
            ctx.moveTo(-12 + gazeX, -9 + browRaise); ctx.quadraticCurveTo(-7 + gazeX, -12 + browRaise, -3 + gazeX, -9 + browRaise);
            ctx.moveTo(3 + gazeX, -9 + browRaise); ctx.quadraticCurveTo(7 + gazeX, -12 + browRaise, 12 + gazeX, -9 + browRaise);
            ctx.stroke();

            // Extra-wide horror-comedy 3D eyeballs with iris & catchlights
            if (isSleeping) {
                ctx.strokeStyle = '#14100c'; ctx.lineWidth = 2.2;
                ctx.beginPath(); ctx.arc(-6.8, -2.5, 4.5, Math.PI, 0); ctx.arc(6.8, -2.5, 4.5, Math.PI, 0); ctx.stroke();
            } else {
                const eyeOpenY = (Math.sin(t * 1.3) > 0.985) ? 1.2 : 6.2;
                ctx.fillStyle = '#f8fafc';
                ctx.strokeStyle = 'rgba(20, 16, 12, 0.45)'; ctx.lineWidth = 1.4;
                ctx.beginPath();
                ctx.ellipse(-6.8 + gazeX, -2.5, 5.6, eyeOpenY, 0, 0, Math.PI * 2);
                ctx.ellipse(6.8 + gazeX, -2.5, 5.6, eyeOpenY, 0, 0, Math.PI * 2);
                ctx.fill(); ctx.stroke();
                if (eyeOpenY > 2) {
                    ctx.fillStyle = '#451a03';
                    ctx.beginPath(); ctx.arc(-6.5 + gazeX, -2.2, 2.7, 0, Math.PI * 2); ctx.arc(6.5 + gazeX, -2.2, 2.7, 0, Math.PI * 2); ctx.fill();
                    ctx.fillStyle = '#090d16';
                    ctx.beginPath(); ctx.arc(-6.5 + gazeX, -2.2, 1.3, 0, Math.PI * 2); ctx.arc(6.5 + gazeX, -2.2, 1.3, 0, Math.PI * 2); ctx.fill();
                    ctx.fillStyle = '#ffffff';
                    ctx.beginPath(); ctx.arc(-7.6 + gazeX, -3.6, 1.0, 0, Math.PI * 2); ctx.arc(5.4 + gazeX, -3.6, 1.0, 0, Math.PI * 2); ctx.fill();
                }
            }

            // Sculpted clay mouth with upper teeth when speaking or shocked/scared
            if (isSpeaking && Math.sin(t * 18) > -0.25) {
                const mh = 3.5 + Math.abs(Math.sin(t * 18)) * 2.4;
                ctx.fillStyle = '#3f0a0a';
                ctx.beginPath(); ctx.ellipse(gazeX, 12, 5.2, mh, 0, 0, Math.PI * 2); ctx.fill();
                ctx.fillStyle = '#f8fafc';
                ctx.fillRect(gazeX - 3.6, 12 - mh + 0.5, 7.2, 1.8);
            } else if (emotion === 'shocked' || emotion === 'scared' || emotion === 'surprised') {
                ctx.fillStyle = '#450a0a';
                ctx.beginPath(); ctx.ellipse(gazeX, 12.2, 4.4, 4.2, 0, 0, Math.PI * 2); ctx.fill();
                ctx.fillStyle = '#f8fafc';
                ctx.fillRect(gazeX - 3.0, 8.6, 6.0, 1.7);
            } else if (emotion === 'sad' || emotion === 'worried' || emotion === 'angry') {
                ctx.strokeStyle = '#3b1510'; ctx.lineWidth = 2.0;
                ctx.beginPath(); ctx.arc(gazeX, 15.5, 5.0, Math.PI * 1.18, Math.PI * 1.82); ctx.stroke();
            } else {
                ctx.strokeStyle = '#3b1510'; ctx.lineWidth = 2.0;
                ctx.beginPath(); ctx.arc(gazeX, 10.5, 4.8, Math.PI * 0.15, Math.PI * 0.85); ctx.stroke();
            }

            ctx.restore();
            ctx.restore();
        }
        `;
    }

    const __toolkitScope = (function() {
        const TOOLKIT_INIT = createToolkitFactorySource()
            .replace(/__TOOLKIT_HANDLE__/g, JSON.stringify(STORY.handle || '@zuppo.ai4'));
        const factory = new Function('CHARACTERS_ARG', TOOLKIT_INIT + '\nreturn { lerp, clamp, smoothstep, drawCharacter, draw3DClayCharacter, draw3DHaveliCourtyard, draw3DMistyNightForest, drawRain, drawFog, drawLanternGlow, drawFootprints, drawVignette, drawAnimal, drawBird, drawTree, drawCloud, drawBadge, drawHeart, drawFlame, drawLightning, drawWatermark, drawChakuKnife, drawKulhadiAxe, characters: CHARACTERS_ARG };');
        return factory(CHARACTERS);
    })();

    const lerp = __toolkitScope.lerp;
    const drawZuppoWatermark = (ctx, x = 180, y = 616) => __toolkitScope.drawWatermark(ctx, x, y);
    const drawTopBadgePill = () => {};
    const drawCartoonTree = __toolkitScope.drawTree;
    const drawFluffyCloud = __toolkitScope.drawCloud;
    const drawChakuKnife = __toolkitScope.drawChakuKnife;
    const drawKulhadiAxe = __toolkitScope.drawKulhadiAxe;
    const drawCharacterActor = __toolkitScope.drawCharacter;
    const draw3DClayCharacter = __toolkitScope.draw3DClayCharacter;
    const draw3DHaveliCourtyard = __toolkitScope.draw3DHaveliCourtyard;
    const draw3DMistyNightForest = __toolkitScope.draw3DMistyNightForest;

    // =========================================================================
    // 6B. ISOLATED sandbox="allow-scripts" IFRAME ENGINE (TOKEN-GATED MODULE)
    // =========================================================================
    const SANDBOX_MODULE_URL = (typeof window.__SANDBOX_MODULE_URL__ === 'string') ? window.__SANDBOX_MODULE_URL__.trim() : '';
    const HAS_STAGE2_MODULE = typeof STAGE2_MODULE_JS === 'string' && STAGE2_MODULE_JS.trim().length > 10;
    const USE_SANDBOX_RENDERER = Boolean(SANDBOX_MODULE_URL) || HAS_STAGE2_MODULE || (typeof RENDER_SCENE_BODY === 'string' && RENDER_SCENE_BODY.trim().length > 10);
    const sandboxStageCanvas = document.createElement('canvas');
    sandboxStageCanvas.width = 360;
    sandboxStageCanvas.height = 640;
    const sandboxStageCtx = sandboxStageCanvas.getContext('2d', { alpha: false });
    let sandboxReady = false;
    let sandboxBroken = false;
    let sandboxHasFrame = false;
    let sandboxFrameInFlight = false;
    let sandboxInFlightSince = 0;
    let sandboxReqCounter = 1;
    let lastLoggedClipUid = '';
    let lastSandboxErrMsg = '';
    const pendingSandboxFrames = new Map();
    let sandboxIframe = null;

    if (USE_SANDBOX_RENDERER) {
        let sandboxHtml = '';
        if (SANDBOX_MODULE_URL) {
            const absModUrl = (SANDBOX_MODULE_URL.startsWith('http://') || SANDBOX_MODULE_URL.startsWith('https://'))
                ? SANDBOX_MODULE_URL
                : (window.location.origin + SANDBOX_MODULE_URL);
            sandboxHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"/></head><body style="margin:0;overflow:hidden;"><script src="${escapeHtml(absModUrl)}"><\/script></body></html>`;
        } else {
            const sandboxHelpersCode = createToolkitFactorySource().replace(/__TOOLKIT_HANDLE__/g, JSON.stringify(STORY.handle || '@zuppo.ai4'));
            sandboxHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"/></head><body style="margin:0;overflow:hidden;"><canvas id="c" width="360" height="640"></canvas><canvas id="sm" width="18" height="32"></canvas><script>
        (function(){
            'use strict';
            const canvas = document.getElementById('c');
            const ctx = canvas.getContext('2d', { alpha: false });
            const smCanvas = document.getElementById('sm');
            const smCtx = smCanvas.getContext('2d', { willReadFrequently: true });
            let compiledFn = null;
            let stage2Renderers = null;
            let stage2Helpers = null;
            let helpersObj = null;

            ${sandboxHelpersCode}

            function sampleThumb() {
                smCtx.clearRect(0, 0, 18, 32);
                smCtx.drawImage(canvas, 0, 0, 18, 32);
                const d = smCtx.getImageData(0, 0, 18, 32).data;
                let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0;
                const vec = new Uint8Array(18 * 32 * 3);
                for (let i = 0, j = 0; i < d.length; i += 4, j += 3) {
                    const r = d[i], g = d[i + 1], b = d[i + 2];
                    vec[j] = r; vec[j + 1] = g; vec[j + 2] = b;
                    if (r < rMin) rMin = r; if (r > rMax) rMax = r;
                    if (g < gMin) gMin = g; if (g > gMax) gMax = g;
                    if (b < bMin) bMin = b; if (b > bMax) bMax = b;
                }
                const variance = (rMax - rMin) + (gMax - gMin) + (bMax - bMin);
                return { vec, variance };
            }

            window.addEventListener('message', async function(ev) {
                const msg = ev.data;
                if (!msg || typeof msg !== 'object') return;
                if (msg.type === 'INIT_SCRIPT') {
                    try {
                        let sandboxHorror3DPBR = null;
                        if (typeof msg.horror3dPbrSrc === 'string' && msg.horror3dPbrSrc.length > 40) {
                            try {
                                const hm = { exports: {} };
                                (new Function('module', 'exports', msg.horror3dPbrSrc))(hm, hm.exports);
                                sandboxHorror3DPBR = hm.exports || null;
                            } catch (_) { sandboxHorror3DPBR = null; }
                        }
                        const render3DPBRHorrorScene = function(c, t, o) {
                            const opts = Object.assign({}, o || {});
                            if (!opts.width) opts.width = (c && c.canvas && c.canvas.width > 360) ? c.canvas.width : 720;
                            if (!opts.height) opts.height = (c && c.canvas && c.canvas.height > 640) ? c.canvas.height : 1280;
                            if (!opts.destWidth) opts.destWidth = 360;
                            if (!opts.destHeight) opts.destHeight = 640;
                            if (sandboxHorror3DPBR && typeof sandboxHorror3DPBR.render3DPBRHorrorScene === 'function') {
                                sandboxHorror3DPBR.render3DPBRHorrorScene(c, t || 0, opts);
                                return;
                            }
                            draw3DHaveliCourtyard(c, t || 0, { w: 360, h: 640 });
                        };
                        const drawHorrorSubtitleHUD = function(c, w, h, t, o) {
                            if (sandboxHorror3DPBR && typeof sandboxHorror3DPBR.drawHorrorSubtitleHUD === 'function') {
                                sandboxHorror3DPBR.drawHorrorSubtitleHUD(c, w || 360, h || 640, t || 0, o || {});
                            }
                        };
                        const __c3dScope = { Math, Object, Array, Number, String, Boolean, JSON, Float32Array, Uint16Array, Map, Set, document, console };
                        const __loadC3D = (code) => {
                            if (typeof code === 'string' && code.length > 40) {
                                try {
                                    const m = { exports: {} };
                                    (new Function('module', 'exports', 'Cartoon3DEngine', 'Cartoon3DCharacters', 'Cartoon3DEnvironments', 'Cartoon3DCamera', code))(
                                        m, m.exports,
                                        globalThis.Cartoon3DEngine, globalThis.Cartoon3DCharacters, globalThis.Cartoon3DEnvironments, globalThis.Cartoon3DCamera
                                    );
                                    return m.exports;
                                } catch (_) { return null; }
                            }
                            return null;
                        };
                        if (msg.cartoon3dEngineSrc) globalThis.Cartoon3DEngine = __loadC3D(msg.cartoon3dEngineSrc);
                        if (msg.cartoon3dCharsSrc) globalThis.Cartoon3DCharacters = __loadC3D(msg.cartoon3dCharsSrc);
                        if (msg.cartoon3dEnvsSrc) globalThis.Cartoon3DEnvironments = __loadC3D(msg.cartoon3dEnvsSrc);
                        if (msg.cartoon3dCameraSrc) globalThis.Cartoon3DCamera = __loadC3D(msg.cartoon3dCameraSrc);
                        if (msg.cartoon3dSceneSrc) globalThis.Cartoon3DScene = __loadC3D(msg.cartoon3dSceneSrc);
                        if (msg.metroCartoonSrc) globalThis.MetroCartoon = __loadC3D(msg.metroCartoonSrc);
                        const renderVolumetricCartoonScene = function(c, cfg, ltArg, stArg) {
                            if (globalThis.MetroCartoon && typeof globalThis.MetroCartoon.renderVolumetricCartoonScene === 'function') {
                                globalThis.MetroCartoon.renderVolumetricCartoonScene(c, cfg || {}, ltArg || 0, stArg || {});
                                return;
                            }
                            if (globalThis.Cartoon3DScene && typeof globalThis.Cartoon3DScene.render3DCartoonScene === 'function') {
                                globalThis.Cartoon3DScene.render3DCartoonScene(c, cfg || {}, ltArg || 0, stArg || {});
                                return;
                            }
                            render3DPBRHorrorScene(c, ltArg || 0, cfg || {});
                        };
                        const render3DCartoonScene = function(c, cfg, ltArg, stArg) {
                            const conf = cfg || {};
                            if (!conf.useWebGL3D && globalThis.MetroCartoon && typeof globalThis.MetroCartoon.renderVolumetricCartoonScene === 'function') {
                                globalThis.MetroCartoon.renderVolumetricCartoonScene(c, conf, ltArg || 0, stArg || {});
                                return;
                            }
                            if (globalThis.Cartoon3DScene && typeof globalThis.Cartoon3DScene.render3DCartoonScene === 'function') {
                                globalThis.Cartoon3DScene.render3DCartoonScene(c, conf, ltArg || 0, stArg || {});
                                return;
                            }
                            render3DPBRHorrorScene(c, ltArg || 0, conf);
                        };
                        helpersObj = Object.freeze({
                            lerp, clamp, smoothstep, drawCharacter, draw3DClayCharacter, draw3DCharacter: draw3DClayCharacter,
                            draw3DHaveliCourtyard, draw3DMistyNightForest, drawRain, drawFog, drawLanternGlow, drawFootprints, drawVignette,
                            render3DPBRHorrorScene, drawHorrorSubtitleHUD, Horror3DPBR: sandboxHorror3DPBR,
                            renderVolumetricCartoonScene,
                            render3DCartoonScene,
                            MetroCartoon: globalThis.MetroCartoon || null,
                            Cartoon3DEngine: globalThis.Cartoon3DEngine || null,
                            Cartoon3DCharacters: globalThis.Cartoon3DCharacters || null,
                            Cartoon3DEnvironments: globalThis.Cartoon3DEnvironments || null,
                            Cartoon3DCamera: globalThis.Cartoon3DCamera || null,
                            drawAnimal, drawBird,
                            drawTree, drawCloud, drawBadge, drawHeart, drawFlame, drawLightning, drawWatermark,
                            drawSpeechBubble: function(){}, drawTypedSpeechBubble: function(){},
                            drawArm: function(c,sx,sy,ex,ey,hx,hy,sc,sk,o){o=o||{};c.save();c.lineCap='round';c.lineJoin='round';c.strokeStyle=o.outline||'#14100c';c.lineWidth=(o.width||9)+3.6;c.beginPath();c.moveTo(sx,sy);c.lineTo(ex,ey);c.lineTo(hx,hy);c.stroke();c.strokeStyle=sc;c.lineWidth=o.width||9;c.beginPath();c.moveTo(sx,sy);c.lineTo(ex,ey);c.lineTo(hx,hy);c.stroke();c.fillStyle=sk;c.strokeStyle=o.outline||'#14100c';c.lineWidth=2;c.beginPath();c.arc(hx,hy,Math.max(4.5,(o.width||9)*0.55),0,Math.PI*2);c.fill();c.stroke();if(typeof o.propFn==='function')o.propFn(c,hx,hy);c.restore();},
                            characters: msg.characters || {},
                            handle: msg.handle || '@zuppo.ai4'
                        });
                        const modSrc = String(msg.stage2ModuleJs || '').trim();
                        if (modSrc) {
                            const modFactory = new Function(
                                'helpers',
                                modSrc + '\\nreturn { helpers: (typeof SCENE_HELPERS !== "undefined" ? SCENE_HELPERS : {}), renderers: (typeof SCENE_RENDERERS !== "undefined" ? SCENE_RENDERERS : {}) };'
                            );
                            const modOut = modFactory(helpersObj) || {};
                            stage2Helpers = modOut.helpers || {};
                            stage2Helpers.drawSpeechBubble = function(){};
                            stage2Helpers.drawTypedSpeechBubble = function(){};
                            stage2Renderers = modOut.renderers || {};
                            compiledFn = null;
                        } else {
                            stage2Renderers = null;
                            compiledFn = new Function('ctx', 'sceneType', 'lt', 'clipSrcDur', 'zoom', 'helpers', msg.renderSceneBody || '');
                        }

                        const seen = new Set();
                        const thumbs = [];
                        const clips = Array.isArray(msg.clips) ? msg.clips : [];
                        for (let i = 0; i < clips.length; i++) {
                            const cl = clips[i];
                            if (!cl || !cl.sceneType || seen.has(cl.sceneType)) continue;
                            seen.add(cl.sceneType);
                            const dur = Math.max(0.5, Number(cl.srcDuration) || 4.0);
                            const pts = [0, dur * 0.5, Math.max(0, dur - 0.1)];
                            let midThumb = null;
                            for (let p = 0; p < pts.length; p++) {
                                ctx.setTransform(1,0,0,1,0,0);
                                ctx.fillStyle = '#0f172a';
                                ctx.fillRect(0, 0, 360, 640);
                                const stateArg = { isSpeaking: p === 1, mouthOpen: p === 1, handle: msg.handle || '@zuppo.ai4', characters: msg.characters || {} };
                                if (stage2Renderers) {
                                    const fn = stage2Renderers[cl.sceneType];
                                    if (typeof fn !== 'function') throw new Error('Missing SCENE_RENDERERS.' + cl.sceneType);
                                    fn(ctx, pts[p], dur, p === 1 ? 1.0 : (Number(cl.zoom) || 1.0), stateArg);
                                } else if (compiledFn) {
                                    compiledFn(ctx, cl.sceneType, pts[p], dur, p === 1 ? 1.0 : (Number(cl.zoom) || 1.0), helpersObj);
                                }
                                if (p === 1) midThumb = sampleThumb();
                            }
                            if (midThumb && midThumb.variance < 12) {
                                throw new Error('Blank/solid-color scene rendered for ' + cl.sceneType);
                            }
                            if (midThumb) thumbs.push({ sceneType: cl.sceneType, vec: midThumb.vec });
                        }
                        for (let a = 0; a < thumbs.length; a++) {
                            for (let b = a + 1; b < thumbs.length; b++) {
                                const va = thumbs[a].vec, vb = thumbs[b].vec;
                                let diff = 0;
                                for (let k = 0; k < va.length; k++) diff += Math.abs(va[k] - vb[k]);
                                const meanDelta = diff / va.length;
                                if (meanDelta < 0.2) {
                                    throw new Error('Duplicate scene visuals: ' + thumbs[a].sceneType + ' vs ' + thumbs[b].sceneType);
                                }
                            }
                        }
                        parent.postMessage({ source: 'zuppo-scene-sandbox', type: 'INIT_RESULT', ok: true }, '*');
                    } catch (err) {
                        parent.postMessage({ source: 'zuppo-scene-sandbox', type: 'INIT_RESULT', ok: false, error: (err && err.message) ? err.message : String(err) }, '*');
                    }
                } else if (msg.type === 'RENDER_FRAME') {
                    const reqId = msg.reqId;
                    try {
                        const scale = Math.max(1, Math.min(6, Number(msg.scale) || 1));
                        const baseW = Number(msg.baseW) || 360;
                        const baseH = Number(msg.baseH) || 640;
                        const cw = Math.round(baseW * scale);
                        const ch = Math.round(baseH * scale);
                        if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
                        ctx.setTransform(scale, 0, 0, scale, 0, 0);
                        ctx.clearRect(0, 0, baseW, baseH);
                        const stateArg = {
                            isSpeaking: Boolean(msg.isSpeaking),
                            mouthOpen: Boolean(msg.mouthOpen),
                            handle: msg.handle || '@zuppo.ai4',
                            overrideCharacter: msg.overrideCharacter || '',
                            aspectRatio: msg.aspectRatio || '9:16',
                            destWidth: cw,
                            destHeight: ch,
                            characters: (helpersObj && helpersObj.characters) || {}
                        };
                        if (stage2Renderers) {
                            const fn = stage2Renderers[msg.sceneType];
                            if (typeof fn === 'function') {
                                ctx.save();
                                if ((msg.zoom || 1) > 1) {
                                    ctx.translate(180, 320); ctx.scale(msg.zoom, msg.zoom); ctx.translate(-180, -320);
                                }
                                fn(ctx, msg.lt, msg.clipSrcDur, msg.zoom, stateArg);
                                ctx.restore();
                            }
                        } else if (compiledFn && helpersObj) {
                            ctx.save();
                            if ((msg.zoom || 1) > 1) {
                                ctx.translate(180, 320); ctx.scale(msg.zoom, msg.zoom); ctx.translate(-180, -320);
                            }
                            compiledFn(ctx, msg.sceneType, msg.lt, msg.clipSrcDur, msg.zoom, helpersObj);
                            ctx.restore();
                        }
                        if (typeof createImageBitmap === 'function') {
                            const bmp = await createImageBitmap(canvas);
                            parent.postMessage({ source: 'zuppo-scene-sandbox', type: 'FRAME_DONE', reqId, ok: true, bmp }, '*', [bmp]);
                        } else {
                            parent.postMessage({ source: 'zuppo-scene-sandbox', type: 'FRAME_DONE', reqId, ok: false, error: 'no-bitmap' }, '*');
                        }
                    } catch (err) {
                        parent.postMessage({ source: 'zuppo-scene-sandbox', type: 'FRAME_DONE', reqId, ok: false, error: (err && err.message) ? err.message : String(err) }, '*');
                    }
                }
            });
            parent.postMessage({ source: 'zuppo-scene-sandbox', type: 'SANDBOX_BOOTED' }, '*');
        })();
        <\/script></body></html>`;
        }

        sandboxIframe = document.createElement('iframe');
        sandboxIframe.setAttribute('sandbox', 'allow-scripts');
        sandboxIframe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:360px;height:640px;border:0;opacity:0;pointer-events:none;';
        sandboxIframe.srcdoc = sandboxHtml;
        document.body.appendChild(sandboxIframe);

        window.addEventListener('message', ev => {
            const msg = ev.data;
            if (!msg || msg.source !== 'zuppo-scene-sandbox' || ev.source !== sandboxIframe.contentWindow) return;
            if (msg.type === 'SANDBOX_BOOTED') {
                sandboxIframe.contentWindow.postMessage({
                    type: 'INIT_SCRIPT',
                    stage2ModuleJs: SANDBOX_MODULE_URL ? '' : (STAGE2_MODULE_JS || ''),
                    renderSceneBody: SANDBOX_MODULE_URL ? '' : (RENDER_SCENE_BODY || ''),
                    horror3dPbrSrc: typeof HORROR_3D_PBR_SRC === 'string' ? HORROR_3D_PBR_SRC : '',
                    cartoon3dEngineSrc: typeof CARTOON_3D_ENGINE_SRC === 'string' ? CARTOON_3D_ENGINE_SRC : '',
                    cartoon3dCharsSrc: typeof CARTOON_3D_CHARS_SRC === 'string' ? CARTOON_3D_CHARS_SRC : '',
                    cartoon3dEnvsSrc: typeof CARTOON_3D_ENVS_SRC === 'string' ? CARTOON_3D_ENVS_SRC : '',
                    cartoon3dCameraSrc: typeof CARTOON_3D_CAMERA_SRC === 'string' ? CARTOON_3D_CAMERA_SRC : '',
                    cartoon3dSceneSrc: typeof CARTOON_3D_SCENE_SRC === 'string' ? CARTOON_3D_SCENE_SRC : '',
                    metroCartoonSrc: typeof METRO_CARTOON_SRC === 'string' ? METRO_CARTOON_SRC : '',
                    characters: CHARACTERS,
                    handle: STORY.handle || '@zuppo.ai4',
                    clips: STORY.clips
                }, '*');
            } else if (msg.type === 'INIT_RESULT') {
                if (msg.ok) {
                    sandboxReady = true;
                    const first = STORY.clips[0];
                    if (first) requestSandboxPreviewBitmap(first.sceneType, 0, first.srcDuration, first.zoom || 1.0, false, false);
                } else {
                    sandboxBroken = true;
                    lastSandboxErrMsg = msg.error || 'Dry-run smoke test failed inside sandbox';
                    console.warn('[Zuppo Sandbox] INIT_RESULT failed:', lastSandboxErrMsg);
                    notifyParent('SANDBOX_ERROR', { message: lastSandboxErrMsg });
                }
            } else if (msg.type === 'FRAME_DONE') {
                const resolver = pendingSandboxFrames.get(msg.reqId);
                if (resolver) {
                    pendingSandboxFrames.delete(msg.reqId);
                    resolver(msg);
                } else if (msg.bmp) {
                    const hadFrame = sandboxHasFrame;
                    const fmtNow = getCurrentFormat();
                    if (sandboxStageCanvas.width !== fmtNow.vW || sandboxStageCanvas.height !== fmtNow.vH) {
                        sandboxStageCanvas.width = fmtNow.vW;
                        sandboxStageCanvas.height = fmtNow.vH;
                    }
                    sandboxStageCtx.drawImage(msg.bmp, 0, 0, fmtNow.vW, fmtNow.vH);
                    msg.bmp.close();
                    sandboxHasFrame = true;
                    sandboxFrameInFlight = false;
                    if (!hadFrame || isPaused || isEnded) {
                        const fmt = getCurrentFormat();
                        try { renderCompositeFrame(previewCtx, fmt.pW, fmt.pH, elapsed, null, sandboxStageCanvas); } catch (e) {}
                    }
                } else {
                    if (msg.error) {
                        lastSandboxErrMsg = msg.error;
                        console.warn('[Zuppo Sandbox] FRAME_DONE error:', msg.error);
                    }
                    sandboxFrameInFlight = false;
                }
            }
        });
    }

    function requestSandboxPreviewBitmap(sceneType, lt, clipSrcDur, zoom = 1.0, isSpeaking = false, mouthOpen = false, transOpts = null, overrideCharacter = '') {
        if (!sandboxReady || sandboxBroken || !sandboxIframe || !sandboxIframe.contentWindow) return;
        if (sandboxFrameInFlight) {
            if (performance.now() - sandboxInFlightSince < 1000) return;
            sandboxFrameInFlight = false;
        }
        sandboxFrameInFlight = true;
        sandboxInFlightSince = performance.now();
        const reqId = ++sandboxReqCounter;
        const fmtNow = getCurrentFormat();
        const payload = {
            type: 'RENDER_FRAME', reqId, sceneType, lt, clipSrcDur, zoom, scale: 2,
            baseW: fmtNow.vW, baseH: fmtNow.vH, aspectRatio: studioState.aspectRatio,
            isSpeaking, mouthOpen, handle: STORY.handle || '@zuppo.ai4',
            overrideCharacter: overrideCharacter || ''
        };
        if (transOpts) {
            payload.prevScene = transOpts.prevScene;
            payload.transType = transOpts.transType;
            payload.transFrac = transOpts.transFrac;
        }
        sandboxIframe.contentWindow.postMessage(payload, '*');
    }

    function awaitSandboxFrameBitmap(sceneType, lt, clipSrcDur, zoom = 1.0, scale = 2, isSpeaking = false, mouthOpen = false, transOpts = null, overrideCharacter = '') {
        return new Promise(resolve => {
            if (!sandboxReady || sandboxBroken || !sandboxIframe || !sandboxIframe.contentWindow) return resolve(null);
            const reqId = ++sandboxReqCounter;
            const timer = setTimeout(() => { pendingSandboxFrames.delete(reqId); resolve(null); }, 2500);
            pendingSandboxFrames.set(reqId, msg => {
                clearTimeout(timer);
                resolve(msg && msg.ok && msg.bmp ? msg.bmp : null);
            });
            const fmtNow = getCurrentFormat();
            const payload = {
                type: 'RENDER_FRAME', reqId, sceneType, lt, clipSrcDur, zoom, scale,
                baseW: fmtNow.vW, baseH: fmtNow.vH, aspectRatio: studioState.aspectRatio,
                isSpeaking, mouthOpen, handle: STORY.handle || '@zuppo.ai4',
                overrideCharacter: overrideCharacter || ''
            };
            if (transOpts) {
                payload.prevScene = transOpts.prevScene;
                payload.transType = transOpts.transType;
                payload.transFrac = transOpts.transFrac;
            }
            sandboxIframe.contentWindow.postMessage(payload, '*');
        });
    }

    function drawOfficeDeskAndChair(ctx, deskX = 185, floorY = 415) {
        ctx.save();
        ctx.strokeStyle = '#090d16';
        ctx.lineWidth = 2.2;
        // Office chair (behind/beside desk)
        ctx.fillStyle = '#1e293b';
        ctx.beginPath(); ctx.roundRect(deskX - 78, floorY - 82, 34, 42, 6); ctx.fill(); ctx.stroke();
        ctx.fillRect(deskX - 80, floorY - 42, 38, 9); ctx.strokeRect(deskX - 80, floorY - 42, 38, 9);
        ctx.fillStyle = '#475569';
        ctx.fillRect(deskX - 63, floorY - 33, 5, 24);
        ctx.fillRect(deskX - 76, floorY - 9, 30, 5);
        // Wooden Boss Desk
        ctx.fillStyle = '#92400e';
        ctx.fillRect(deskX - 42, floorY - 52, 128, 12); ctx.strokeRect(deskX - 42, floorY - 52, 128, 12);
        ctx.fillStyle = '#78350f';
        ctx.fillRect(deskX - 34, floorY - 40, 14, 40); ctx.strokeRect(deskX - 34, floorY - 40, 14, 40);
        ctx.fillRect(deskX + 64, floorY - 40, 14, 40); ctx.strokeRect(deskX + 64, floorY - 40, 14, 40);
        ctx.fillRect(deskX - 20, floorY - 40, 84, 24); ctx.strokeRect(deskX - 20, floorY - 40, 84, 24);
        // Laptop on desk
        ctx.fillStyle = '#cbd5e1';
        ctx.beginPath(); ctx.moveTo(deskX + 22, floorY - 52); ctx.lineTo(deskX + 34, floorY - 76); ctx.lineTo(deskX + 66, floorY - 76); ctx.lineTo(deskX + 54, floorY - 52); ctx.closePath(); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#38bdf8';
        ctx.beginPath(); ctx.moveTo(deskX + 27, floorY - 55); ctx.lineTo(deskX + 36, floorY - 73); ctx.lineTo(deskX + 61, floorY - 73); ctx.lineTo(deskX + 52, floorY - 55); ctx.closePath(); ctx.fill();
        // Resume paper stack on desk
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(deskX - 26, floorY - 58, 28, 6); ctx.strokeRect(deskX - 26, floorY - 58, 28, 6);
        ctx.restore();
    }

    function drawTeaStall(ctx, stallX = 245, floorY = 410, lt = 0) {
        ctx.save();
        ctx.strokeStyle = '#090d16';
        ctx.lineWidth = 2.2;
        // Awning posts & striped canopy
        ctx.fillStyle = '#78350f';
        ctx.fillRect(stallX - 58, floorY - 135, 6, 135);
        ctx.fillRect(stallX + 52, floorY - 135, 6, 135);
        ctx.fillStyle = '#ef4444';
        ctx.beginPath(); ctx.moveTo(stallX - 68, floorY - 135); ctx.lineTo(stallX + 68, floorY - 135); ctx.lineTo(stallX + 58, floorY - 110); ctx.lineTo(stallX - 58, floorY - 110); ctx.closePath(); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#fef08a';
        for (let sx = stallX - 48; sx < stallX + 48; sx += 24) ctx.fillRect(sx, floorY - 133, 12, 22);
        // Counter
        ctx.fillStyle = '#b45309';
        ctx.fillRect(stallX - 60, floorY - 48, 120, 48); ctx.strokeRect(stallX - 60, floorY - 48, 120, 48);
        // Tea kettle + steaming cups
        ctx.fillStyle = '#94a3b8';
        ctx.beginPath(); ctx.arc(stallX - 20, floorY - 58, 11, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(stallX + 12, floorY - 60, 10, 12); ctx.strokeRect(stallX + 12, floorY - 60, 10, 12);
        ctx.fillRect(stallX + 28, floorY - 60, 10, 12); ctx.strokeRect(stallX + 28, floorY - 60, 10, 12);
        // Rising steam
        ctx.strokeStyle = 'rgba(255,255,255,0.75)';
        ctx.lineWidth = 1.6;
        for (let s = 0; s < 3; s++) {
            const sy = floorY - 66 - ((lt * 18 + s * 8) % 20);
            ctx.beginPath(); ctx.arc(stallX + 17 + s * 11, sy, 3, 0, Math.PI); ctx.stroke();
        }
        ctx.restore();
    }

    function renderSceneStatusSlate(ctx, heading, detail) {
        ctx.save();
        ctx.fillStyle = '#090d16';
        ctx.fillRect(0, 0, 360, 640);
        ctx.fillStyle = 'rgba(255,255,255,0.75)';
        ctx.font = '800 14px "Segoe UI", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(String(heading || 'Rendering Scene...'), 180, 300);
        if (detail) {
            ctx.fillStyle = 'rgba(248,113,113,0.9)';
            ctx.font = '600 11px "Segoe UI", sans-serif';
            ctx.fillText(String(detail).slice(0, 48), 180, 326);
        }
        drawZuppoWatermark(ctx, 180, 612);
        ctx.restore();
    }

    function renderProceduralEmergencyFallback(ctx, sceneType, lt = 0, clipSrcDur = 4.0) {
        const low = String(sceneType || '').toLowerCase();
        ctx.save();
        if (typeof METRO_CARTOON_SRC === 'string' && METRO_CARTOON_SRC.length > 40) {
            try {
                if (!globalThis.__MetroCartoonHost) {
                    const m = { exports: {} };
                    (new Function('module', 'exports', METRO_CARTOON_SRC))(m, m.exports);
                    globalThis.__MetroCartoonHost = m.exports || null;
                }
                if (globalThis.__MetroCartoonHost && typeof globalThis.__MetroCartoonHost.renderVolumetricCartoonScene === 'function') {
                    const chVals = Object.values(CHARACTERS || {});
                    globalThis.__MetroCartoonHost.renderVolumetricCartoonScene(ctx, {
                        environment: /train|metro|station|railway/.test(low) ? 'railway_station' : (/street|road/.test(low) ? 'street' : 'railway_station'),
                        duration: clipSrcDur || 4.0,
                        actors: chVals.slice(0, 2).map((ch, i) => ({
                            id: ch.id || ('c' + i),
                            charDef: ch,
                            startPos: [i === 0 ? -0.4 : 0.7, 0, 0.2],
                            endPos: [i === 0 ? 0.3 : 0.5, 0, 0.6],
                            pose: i === 0 ? 'runWithTray' : 'chase',
                            emotion: i === 0 ? 'scared' : 'angry',
                            isSpeaker: i === 0
                        }))
                    }, lt || 0, { characters: CHARACTERS });
                    drawZuppoWatermark(ctx, 180, 612);
                    ctx.restore();
                    return;
                }
            } catch (_) {}
        }
        if (/forest|jungle|woods|snow|night|road|outside|outdoor/.test(low)) {
            draw3DMistyNightForest(ctx, lt, { w: 360, h: 640, rain: true, footprints: true });
        } else {
            draw3DHaveliCourtyard(ctx, lt, { w: 360, h: 640, rain: /horror|ghost|shadow|candle|soul|haveli|rain|dark|mystery/.test(low) });
        }
        const charKeys = Object.keys(CHARACTERS || {}).slice(0, 3);
        const xs = charKeys.length === 1 ? [180] : (charKeys.length === 2 ? [118, 242] : [78, 180, 282]);
        charKeys.forEach((ck, idx) => {
            try {
                drawCharacterActor(ctx, CHARACTERS[ck], {
                    x: xs[idx] || 180,
                    y: 468,
                    scale: 0.96,
                    emotion: /horror|scary|ghost|soul|dark/.test(low) ? 'scared' : 'happy',
                    isSpeaking: true
                }, lt);
            } catch (_) {}
        });
        drawZuppoWatermark(ctx, 180, 612);
        ctx.restore();
    }

    function renderSceneByType(ctx, sceneType, lt, clipSrcDur, zoom = 1.0, overrideBmp = null, isSpeaking = false, mouthOpen = false, overrideCharacter = '') {
        const curFmt = getCurrentFormat();
        if (overrideBmp) {
            try {
                ctx.drawImage(overrideBmp, 0, 0, curFmt.vW, curFmt.vH);
                return;
            } catch (e) {}
        }
        if (USE_SANDBOX_RENDERER) {
            if (sandboxBroken) {
                renderProceduralEmergencyFallback(ctx, sceneType, lt, clipSrcDur);
                return;
            }
            requestSandboxPreviewBitmap(sceneType, lt, clipSrcDur, zoom, isSpeaking, mouthOpen, null, overrideCharacter);
            if (sandboxHasFrame) {
                try {
                    ctx.drawImage(sandboxStageCanvas, 0, 0, curFmt.vW, curFmt.vH);
                    return;
                } catch (e) {}
            }
            renderProceduralEmergencyFallback(ctx, sceneType, lt, clipSrcDur);
            return;
        }
        ctx.save();
        if (zoom > 1.0) {
            ctx.translate(180, 320);
            ctx.scale(zoom, zoom);
            ctx.translate(-180, -320);
        }

        try {
__RENDER_SCENES_JS__
        } catch (err) {
            console.warn('[Zuppo Preview] Renderer error on sceneType=' + sceneType, err);
            renderSceneStatusSlate(ctx, 'Scene Render Error', sceneType);
        }

        ctx.restore();
    }

    const prevSceneCanvas = document.createElement('canvas');
    prevSceneCanvas.width = 360;
    prevSceneCanvas.height = 640;
    const prevSceneCtx = prevSceneCanvas.getContext('2d', { alpha: false });

    function renderActiveClipAtVideoTime(ctx, videoT, overrideBmp = null) {
        const info = getClipAtVideoTime(videoT);
        const c = info.clip;
        if (c && c.uid !== lastLoggedClipUid) {
            lastLoggedClipUid = c.uid;
            const hasTpl = Boolean(SCENE_TEMPLATES && SCENE_TEMPLATES[c.sceneType]);
            console.debug('[Zuppo Clip]', { uid: c.uid, sceneType: c.sceneType, hasTemplate: hasTpl, sandboxReady, sandboxBroken });
        }
        const localSrcTime = c.srcStart + info.offsetInPlay * (c.speed || 1.0);
        const totalSrcEnd = c.srcStart + c.srcDuration;
        const transType = String(c.transition || 'crossfade');
        const transDur = 0.30;
        const isSpeaking = STORY.beats.some(b => videoT >= b.start && videoT < b.end);
        const mouthOpen = isSpeaking && ((videoT * 7.5) % 1 > 0.42);

        const curFmt = getCurrentFormat();
        if (overrideBmp) {
            try {
                ctx.drawImage(overrideBmp, 0, 0, curFmt.vW, curFmt.vH);
                return;
            } catch (e) {}
        }

        if (!overrideBmp && info.prevClip && transType !== 'cut' && info.offsetInPlay < transDur) {
            const frac = Math.max(0, Math.min(1, info.offsetInPlay / transDur));
            const pEnd = info.prevClip.srcStart + info.prevClip.srcDuration;
            if (USE_SANDBOX_RENDERER && !sandboxBroken) {
                requestSandboxPreviewBitmap(c.sceneType, localSrcTime, totalSrcEnd, c.zoom || 1.0, isSpeaking, mouthOpen, {
                    prevScene: { sceneType: info.prevClip.sceneType, lt: pEnd, clipSrcDur: pEnd, zoom: info.prevClip.zoom || 1.0 },
                    transType,
                    transFrac: frac
                }, c.overrideCharacter || '');
                if (sandboxHasFrame) {
                    try { ctx.drawImage(sandboxStageCanvas, 0, 0, curFmt.vW, curFmt.vH); return; } catch (e) {}
                }
                renderProceduralEmergencyFallback(ctx, c.sceneType, localSrcTime, totalSrcEnd);
                return;
            }
            prevSceneCtx.clearRect(0, 0, 360, 640);
            renderSceneByType(prevSceneCtx, info.prevClip.sceneType, pEnd, pEnd, info.prevClip.zoom || 1.0);

            if (transType === 'slideLeft') {
                const dx = Math.round(frac * 360);
                ctx.drawImage(prevSceneCanvas, -dx, 0);
                ctx.save();
                ctx.translate(360 - dx, 0);
                renderSceneByType(ctx, c.sceneType, localSrcTime, totalSrcEnd, c.zoom || 1.0);
                ctx.restore();
            } else {
                ctx.drawImage(prevSceneCanvas, 0, 0);
                ctx.save();
                ctx.globalAlpha = frac;
                if (transType === 'zoomIn') {
                    const z = 1.08 - 0.08 * frac;
                    ctx.translate(180, 320);
                    ctx.scale(z, z);
                    ctx.translate(-180, -320);
                }
                renderSceneByType(ctx, c.sceneType, localSrcTime, totalSrcEnd, c.zoom || 1.0);
                ctx.restore();
            }
            return;
        }

        renderSceneByType(ctx, c.sceneType, localSrcTime, totalSrcEnd, c.zoom || 1.0, overrideBmp, isSpeaking, mouthOpen, c.overrideCharacter || '');
    }

    // =========================================================================
    // 7. SUBTITLE CANVAS RENDERER
    // =========================================================================
    function wrapLines(ctx, words, maxW, spW = 6, popScale = 1.07) {
        const lines = [];
        let cur = [], curW = 0;
        const safeSp = Math.max(spW || 0, 5);
        words.forEach((word, idx) => {
            const ww = ctx.measureText(word).width * popScale;
            if (cur.length > 0 && curW + safeSp + ww > maxW) {
                lines.push(cur);
                cur = [{ word, idx }];
                curW = ww;
            } else {
                cur.push({ word, idx });
                curW += (cur.length > 1 ? safeSp : 0) + ww;
            }
        });
        if (cur.length) lines.push(cur);
        return lines;
    }

    function drawEditableSubtitles(ctx, videoT, vW = 360, vH = 640) {
        if (!studioState.subtitleEnabled) return;

        const beat = STORY.beats.find(b => videoT >= b.start && videoT < b.end);
        if (!beat) return;

        const text = getBeatText(beat);
        const words = text.trim().split(/\s+/).filter(Boolean);
        if (!words.length) return;

        const dur = Math.max(0.1, beat.end - beat.start);
        const age = videoT - beat.start;
        const activeWordIdx = Math.min(words.length - 1, Math.floor((age / dur) * words.length));

        const posY = (studioState.subtitleYPercent / 100) * vH;
        const maxBoxW = vW === 360 ? 332 : (vW - 24);
        const maxTextW = vW === 360 ? 304 : Math.max(180, maxBoxW - 28);
        let fs = vW > vH ? Math.max(15, Math.round(studioState.subtitleFontSize * 0.9)) : studioState.subtitleFontSize;

        ctx.save();
        ctx.translate(vW * 0.5, posY);

        const hlWord = String(beat.highlightWord || beat.goldWord || '').trim().toLowerCase();
        const st = studioState.subtitleStyle || 'classicGold';
        const popScale = 1.07;

        let allLines = [];
        let visLines = [];
        let lineWidths = [];
        let maxLineW = 60;
        let spW = 6;
        let activeLine = 0;

        // Shrink font step-by-step if any token/line would exceed safe pill width
        for (let attempt = 0; attempt < 6; attempt++) {
            ctx.font = `900 ${fs}px "Segoe UI", "Noto Sans Devanagari", Impact, sans-serif`;
            spW = Math.max(ctx.measureText(' ').width, fs * 0.30);
            allLines = wrapLines(ctx, words, maxTextW, spW, popScale);
            activeLine = 0;
            allLines.forEach((ln, i) => {
                if (ln.some(tk => tk.idx === activeWordIdx)) activeLine = i;
            });
            const startLine = Math.max(0, Math.min(allLines.length - 2, activeLine - (activeLine % 2)));
            visLines = allLines.slice(startLine, startLine + 2);
            lineWidths = visLines.map(ln =>
                ln.reduce((sum, tk, i) => {
                    const isHl = tk.idx === activeWordIdx || (hlWord && tk.word.toLowerCase().includes(hlWord));
                    const wMul = (isHl && popScale > 1.0) ? popScale : 1.0;
                    return sum + ctx.measureText(tk.word).width * wMul + (i > 0 ? spW : 0);
                }, 0)
            );
            maxLineW = Math.max(...lineWidths, 60);
            if (maxLineW <= maxTextW || fs <= 11) break;
            fs = Math.max(11, fs - 2);
        }
        if (maxLineW > maxTextW) {
            ctx.scale(maxTextW / maxLineW, 1);
        }

        const lineStep = fs * 1.32;
        const firstY = visLines.length === 1 ? 0 : -(visLines.length - 1) * lineStep * 0.5;
        const boxW = Math.min(maxBoxW, maxLineW + 26);
        const boxH = visLines.length === 1 ? (fs + 16) : (visLines.length * lineStep + 14);
        const halfW = boxW * 0.5;
        const halfH = boxH * 0.5;

        const drawStyledTextLines = (textCfg) => {
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.lineJoin = 'round';
            visLines.forEach((ln, li) => {
                let cx = -lineWidths[li] * 0.5;
                const dy = firstY + li * lineStep;
                ln.forEach(tk => {
                    const isHl = tk.idx === activeWordIdx || (hlWord && tk.word.toLowerCase().includes(hlWord));
                    const ww = ctx.measureText(tk.word).width;
                    const isPop = Boolean(textCfg.popActive && isHl);
                    const drawW = isPop ? ww * popScale : ww;
                    ctx.save();
                    if (isPop) {
                        ctx.translate(cx, dy);
                        ctx.scale(popScale, popScale);
                        ctx.translate(-cx, -dy);
                    }
                    if (textCfg.glowColor) {
                        ctx.shadowColor = isHl ? (textCfg.activeGlow || textCfg.glowColor) : textCfg.glowColor;
                        ctx.shadowBlur = isHl ? 10 : 5;
                    }
                    if (textCfg.strokeWidth > 0) {
                        ctx.lineWidth = textCfg.strokeWidth;
                        ctx.strokeStyle = textCfg.strokeColor || '#090d16';
                        ctx.strokeText(tk.word, cx, dy);
                    }
                    ctx.fillStyle = typeof textCfg.fillFn === 'function'
                        ? textCfg.fillFn(tk, isHl)
                        : (isHl ? (textCfg.activeColor || '#facc15') : (textCfg.baseColor || '#ffffff'));
                    ctx.fillText(tk.word, cx, dy);
                    ctx.restore();
                    cx += drawW + spW;
                });
            });
        };

        if (st === 'neonCyber') {
            ctx.fillStyle = 'rgba(9, 13, 22, 0.86)';
            ctx.strokeStyle = '#22d3ee';
            ctx.lineWidth = 2.0;
            ctx.beginPath(); ctx.roundRect(-halfW, -halfH, boxW, boxH, 10); ctx.fill(); ctx.stroke();
            drawStyledTextLines({ strokeWidth: 3.4, strokeColor: '#050810', baseColor: '#e0f2fe', activeColor: '#f472b6', glowColor: '#22d3ee', activeGlow: '#f472b6', popActive: true });
        } else if (st === 'sunsetGradient') {
            const grad = ctx.createLinearGradient(-halfW, 0, halfW, 0);
            grad.addColorStop(0, '#f97316');
            grad.addColorStop(1, '#ec4899');
            ctx.fillStyle = grad;
            ctx.strokeStyle = '#14100c';
            ctx.lineWidth = 2.0;
            ctx.beginPath(); ctx.roundRect(-halfW, -halfH, boxW, boxH, 10); ctx.fill(); ctx.stroke();
            drawStyledTextLines({ strokeWidth: 3.6, strokeColor: '#14100c', baseColor: '#ffffff', activeColor: '#fef08a', popActive: true });
        } else if (st === 'comicYellow') {
            ctx.fillStyle = '#facc15';
            ctx.strokeStyle = '#111827';
            ctx.lineWidth = 2.6;
            ctx.beginPath(); ctx.roundRect(-halfW, -halfH, boxW, boxH, 9); ctx.fill(); ctx.stroke();
            drawStyledTextLines({ strokeWidth: 0, baseColor: '#111827', activeColor: '#dc2626', popActive: true });
        } else if (st === 'royalGlass') {
            ctx.fillStyle = 'rgba(76, 29, 149, 0.88)';
            ctx.strokeStyle = '#c4b5fd';
            ctx.lineWidth = 1.8;
            ctx.beginPath(); ctx.roundRect(-halfW, -halfH, boxW, boxH, 11); ctx.fill(); ctx.stroke();
            drawStyledTextLines({ strokeWidth: 3.5, strokeColor: '#1e1b4b', baseColor: '#ffffff', activeColor: '#facc15', popActive: true });
        } else if (st === 'fireLava') {
            if (studioState.subtitleBgPill) {
                ctx.fillStyle = 'rgba(28, 10, 10, 0.78)';
                ctx.strokeStyle = '#ef4444';
                ctx.lineWidth = 1.5;
                ctx.beginPath(); ctx.roundRect(-halfW, -halfH, boxW, boxH, 9); ctx.fill(); ctx.stroke();
            }
            drawStyledTextLines({ strokeWidth: 5.0, strokeColor: '#1f0909', baseColor: '#ffffff', activeColor: '#fb923c', glowColor: '#dc2626', activeGlow: '#fef08a', popActive: true });
        } else if (st === 'mintFresh') {
            ctx.fillStyle = 'rgba(6, 95, 70, 0.92)';
            ctx.strokeStyle = '#34d399';
            ctx.lineWidth = 2.0;
            ctx.beginPath(); ctx.roundRect(-halfW, -halfH, boxW, boxH, 10); ctx.fill(); ctx.stroke();
            drawStyledTextLines({ strokeWidth: 3.2, strokeColor: '#022c22', baseColor: '#ffffff', activeColor: '#bef264', popActive: true });
        } else if (st === 'electricBlue') {
            ctx.fillStyle = 'rgba(15, 23, 42, 0.90)';
            ctx.strokeStyle = '#38bdf8';
            ctx.lineWidth = 2.0;
            ctx.beginPath(); ctx.roundRect(-halfW, -halfH, boxW, boxH, 8); ctx.fill(); ctx.stroke();
            ctx.fillStyle = '#38bdf8';
            ctx.fillRect(-halfW + 3, -halfH + 4, 4, boxH - 8);
            ctx.fillRect(halfW - 7, -halfH + 4, 4, boxH - 8);
            drawStyledTextLines({ strokeWidth: 3.4, strokeColor: '#090d16', baseColor: '#f8fafc', activeColor: '#38bdf8', popActive: true });
        } else if (st === 'tornPaper') {
            ctx.save();
            ctx.rotate(-0.015);
            ctx.fillStyle = '#f7f4ec';
            ctx.strokeStyle = '#1f2937';
            ctx.lineWidth = 2.2;
            ctx.beginPath();
            ctx.moveTo(-halfW + 4, -halfH);
            for (let x = -halfW + 14; x < halfW; x += 14) ctx.lineTo(x, -halfH + (((x >> 2) & 1) ? 3 : -1));
            ctx.lineTo(halfW, -halfH + 4);
            ctx.lineTo(halfW - 3, halfH - 3);
            for (let x = halfW - 12; x > -halfW; x -= 14) ctx.lineTo(x, halfH + (((x >> 2) & 1) ? -3 : 1));
            ctx.closePath();
            ctx.fill(); ctx.stroke();
            drawStyledTextLines({ strokeWidth: 0, baseColor: '#1f2937', activeColor: '#dc2626', popActive: true });
            ctx.restore();
        } else if (st === 'rainbowPop') {
            if (studioState.subtitleBgPill) {
                ctx.fillStyle = 'rgba(9, 13, 22, 0.72)';
                ctx.beginPath(); ctx.roundRect(-halfW, -halfH, boxW, boxH, 9); ctx.fill();
            }
            const pal = ['#facc15', '#38bdf8', '#4ade80', '#fb7185', '#c084fc'];
            drawStyledTextLines({
                strokeWidth: 5.2,
                strokeColor: '#090d16',
                popActive: true,
                fillFn: (tk, isHl) => isHl ? pal[tk.idx % pal.length] : '#ffffff'
            });
        } else {
            // classicGold (default)
            if (studioState.subtitleBgPill) {
                ctx.fillStyle = 'rgba(9, 13, 22, 0.72)';
                ctx.strokeStyle = 'rgba(255,255,255,0.18)';
                ctx.lineWidth = 1.0;
                ctx.beginPath(); ctx.roundRect(-halfW, -halfH, boxW, boxH, 9); ctx.fill(); ctx.stroke();
            }
            drawStyledTextLines({ strokeWidth: 5.2, strokeColor: '#090d16', baseColor: '#ffffff', activeColor: '#facc15', popActive: true });
        }

        ctx.restore();
    }

    const featherCanvas = document.createElement('canvas');
    featherCanvas.width = 360;
    featherCanvas.height = 640;
    const featherCtx = featherCanvas.getContext('2d');

    function sampleRowBackgroundRgb(data, y, rowStride) {
        const sampleXs = [6, 36, 82, 134, 180, 226, 278, 324, 353];
        const counts = Object.create(null);
        let bestKey = '';
        let bestCount = -1;
        let bestRgb = [135, 206, 235];
        for (let i = 0; i < sampleXs.length; i++) {
            const idx = (y * 360 + sampleXs[i]) * 4;
            const r = data[idx];
            const g = data[idx + 1];
            const b = data[idx + 2];
            const qKey = `${r >> 3},${g >> 3},${b >> 3}`;
            const c = (counts[qKey] || 0) + 1;
            counts[qKey] = c;
            if (c > bestCount) {
                bestCount = c;
                bestKey = qKey;
                bestRgb = [r, g, b];
            }
        }
        return bestRgb;
    }

    function paintCleanWideBackdrop(ctx, srcH, fmt) {
        const imgData = stageCtx.getImageData(0, 0, 360, srcH).data;
        const step = 4;
        const fitScale = fmt.vH / srcH;
        for (let y = 0; y < srcH; y += step) {
            const [r, g, b] = sampleRowBackgroundRgb(imgData, y, 360);
            ctx.fillStyle = `rgb(${r},${g},${b})`;
            const dy = Math.floor(y * fitScale);
            const dh = Math.ceil((y + step) * fitScale) - dy + 1;
            ctx.fillRect(0, dy, fmt.vW, dh);
        }
    }

    function renderCompositeFrame(ctx, targetW, targetH, videoElapsedSec, cueState, overrideBmp = null) {
        if (cueState) {
            try { triggerLiveAudioCues(videoElapsedSec, cueState); } catch (e) {}
        }
        const fmt = getCurrentFormat();
        const scale = targetW / fmt.vW;

        ctx.save();
        try {
            ctx.scale(scale, scale);

            if ((fmt.vW === 360 && fmt.vH === 640) || overrideBmp || (USE_SANDBOX_RENDERER && sandboxHasFrame)) {
                renderActiveClipAtVideoTime(ctx, videoElapsedSec, overrideBmp);
            } else {
                stageCtx.clearRect(0, 0, 360, 640);
                renderActiveClipAtVideoTime(stageCtx, videoElapsedSec, overrideBmp);
                const srcH = fmt.vW > fmt.vH ? 510 : (fmt.vW === fmt.vH ? 580 : 600);
                const fitScale = fmt.vH / srcH;
                const dstW = 360 * fitScale;
                const dstX = (fmt.vW - dstW) * 0.5;

                paintCleanWideBackdrop(ctx, srcH, fmt);

                // Softly feather left/right edges of centered 360px stage so objects or curved hills blend cleanly
                featherCtx.globalCompositeOperation = 'source-over';
                featherCtx.clearRect(0, 0, 360, srcH);
                featherCtx.drawImage(stageCanvas, 0, 0, 360, srcH, 0, 0, 360, srcH);
                featherCtx.globalCompositeOperation = 'destination-in';
                const edgeFade = featherCtx.createLinearGradient(0, 0, 360, 0);
                edgeFade.addColorStop(0.0, 'rgba(0,0,0,0)');
                edgeFade.addColorStop(0.04, 'rgba(0,0,0,1)');
                edgeFade.addColorStop(0.96, 'rgba(0,0,0,1)');
                edgeFade.addColorStop(1.0, 'rgba(0,0,0,0)');
                featherCtx.fillStyle = edgeFade;
                featherCtx.fillRect(0, 0, 360, srcH);
                featherCtx.globalCompositeOperation = 'source-over';

                ctx.drawImage(featherCanvas, 0, 0, 360, srcH, dstX, 0, dstW, fmt.vH);
                drawZuppoWatermark(ctx, fmt.vW * 0.5, fmt.vH - 18);
            }

            drawEditableSubtitles(ctx, videoElapsedSec, fmt.vW, fmt.vH);
        } catch (err) {
            try { renderSceneStatusSlate(ctx, 'Frame Render Error', err && err.message ? err.message : ''); } catch (e2) {}
        } finally {
            ctx.restore();
        }
    }

    // =========================================================================
    // 8. INSHOT MULTI-TRACK TIMELINE RENDERER & INTERACTIVE TRIM / SCRUB
    // =========================================================================
    function drawAudioWaveformStrip(totalWidthPx, totalDurSec) {
        waveCanvas.width = Math.max(100, Math.round(totalWidthPx));
        waveCanvas.height = 30;
        waveCtx.clearRect(0, 0, waveCanvas.width, 30);

        const bars = Math.max(20, Math.floor(waveCanvas.width / 4));
        for (let i = 0; i < bars; i++) {
            const tAtBar = (i / bars) * totalDurSec;
            let amp = 0.12;

            if (waveformPeaks) {
                const audT = tAtBar - studioState.audioOffset + studioState.audioTrimStart;
                if (loadedAudioBuffer && audT >= 0 && audT <= loadedAudioBuffer.duration) {
                    const idx = Math.min(waveformPeaks.length - 1, Math.floor((audT / loadedAudioBuffer.duration) * waveformPeaks.length));
                    amp = Math.max(0.15, waveformPeaks[idx]);
                } else {
                    amp = 0.05;
                }
            } else {
                const hasSpeech = STORY.beats.some(b => tAtBar >= b.start && tAtBar <= b.end);
                amp = hasSpeech ? (0.35 + Math.abs(Math.sin(i * 0.9)) * 0.55) : 0.12;
            }

            const h = Math.max(3, amp * 24);
            waveCtx.fillStyle = loadedAudioBuffer ? '#4ade80' : '#38bdf8';
            waveCtx.fillRect(i * 4 + 1, (30 - h) * 0.5, 2.2, h);
        }
    }

    function renderInShotTimeline() {
        const pxPerSec = studioState.timelineZoomPx;
        const totalDur = getTotalVideoDuration();
        const totalW = Math.max(440, Math.ceil(totalDur * pxPerSec) + 40);
        inshotTracksInner.style.width = `${totalW}px`;

        inshotRuler.innerHTML = '';
        for (let s = 0; s <= Math.ceil(totalDur); s++) {
            const tick = document.createElement('div');
            tick.className = 'ruler-tick';
            tick.style.left = `${s * pxPerSec}px`;
            tick.textContent = `${s}s`;
            inshotRuler.appendChild(tick);
        }

        inshotVideoTrack.innerHTML = '';
        let cursor = 0;
        const defaultTpl = Object.values(SCENE_TEMPLATES)[0] || { label: 'Scene', color: '#0284c7', defaultDur: 4.0 };
        STORY.clips.forEach((clip, idx) => {
            const pDur = getClipPlayDuration(clip);
            const leftPx = cursor * pxPerSec;
            const widthPx = Math.max(36, pDur * pxPerSec);
            cursor += pDur;

            const tpl = SCENE_TEMPLATES[clip.sceneType] || defaultTpl;
            const isSel = clip.uid === studioState.selectedClipUid;
            const spd = clip.speed || 1.0;
            const spdClass = spd > 1.02 ? 'fast' : (spd < 0.98 ? 'slow' : '');
            const spdText = spd > 1.02 ? `⚡ ${spd.toFixed(2).replace(/\.00$/, '.0')}x`
                : (spd < 0.98 ? `🐢 ${spd.toFixed(2).replace(/\.00$/, '.0')}x` : '1.0x');

            const block = document.createElement('div');
            block.className = `v-clip-block${isSel ? ' selected' : ''}`;
            block.style.left = `${leftPx}px`;
            block.style.width = `${widthPx - 2}px`;
            block.style.background = tpl.color;
            block.dataset.uid = clip.uid;

            block.innerHTML = `
                <div class="trim-handle left" data-edge="left">◀</div>
                <div class="v-clip-title">#${idx + 1} ${escapeHtml(clip.title)}</div>
                <div class="v-clip-badges">
                    <span class="spd-tag ${spdClass}">${spdText}</span>
                    <span class="dur-tag">${pDur.toFixed(1)}s</span>
                </div>
                <div class="trim-handle right" data-edge="right">▶</div>
            `;

            block.addEventListener('mousedown', e => {
                const handle = e.target.closest('.trim-handle');
                studioState.selectedClipUid = clip.uid;
                syncSelectedClipInspector();

                if (handle) {
                    e.stopPropagation();
                    startTrimDrag(e, clip, handle.dataset.edge);
                } else {
                    renderInShotTimeline();
                }
            });

            inshotVideoTrack.appendChild(block);
        });

        drawAudioWaveformStrip(totalW, totalDur);

        inshotSubsTrack.innerHTML = '';
        STORY.beats.forEach(b => {
            const leftPx = b.start * pxPerSec;
            const wPx = Math.max(20, (b.end - b.start) * pxPerSec);
            const pill = document.createElement('div');
            pill.className = 'sub-pill-block';
            pill.style.left = `${leftPx}px`;
            pill.style.width = `${wPx - 2}px`;
            pill.textContent = getBeatText(b);
            inshotSubsTrack.appendChild(pill);
        });

        updateInShotPlayheadUI();
    }

    function startTrimDrag(downEvent, clip, edge) {
        const startX = downEvent.clientX;
        const initSrcStart = clip.srcStart;
        const initSrcDur = clip.srcDuration;
        const spd = clip.speed || 1.0;

        const onMove = moveEvent => {
            const dxPx = moveEvent.clientX - startX;
            const deltaSec = (dxPx / studioState.timelineZoomPx) * spd;

            if (edge === 'right') {
                const otherPlay = STORY.clips.reduce((acc, cl) => acc + (cl.uid === clip.uid ? 0 : getClipPlayDuration(cl)), 0);
                const maxAllowedSrc = Math.max(0.4, (MAX_TOTAL_DURATION - otherPlay) * spd);
                clip.srcDuration = Math.max(0.4, Math.min(25, maxAllowedSrc, roundTenth(initSrcDur + deltaSec)));
            } else {
                const maxShift = initSrcDur - 0.4;
                const shift = Math.max(-initSrcStart, Math.min(maxShift, roundTenth(deltaSec)));
                clip.srcStart = roundTenth(initSrcStart + shift);
                clip.srcDuration = roundTenth(initSrcDur - shift);
            }
            renderInShotTimeline();
            refreshNow();
        };

        const onUp = () => {
            window.removeEventListener('mousemove', onMove);
            window.removeEventListener('mouseup', onUp);
        };
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
    }

    function updateInShotPlayheadUI() {
        const xPx = elapsed * studioState.timelineZoomPx;
        inshotPlayhead.style.left = `${xPx}px`;
        $('inshotPlayheadTime').textContent = `0${formatClock(elapsed)}.${Math.floor((elapsed % 1) * 10)}`;
    }

    let isScrubbingInShot = false;
    function scrubInShotAtClientX(clientX) {
        const rect = inshotScroll.getBoundingClientRect();
        const xInside = (clientX - rect.left) + inshotScroll.scrollLeft;
        const totalDur = getTotalVideoDuration();
        elapsed = snapToFrame(Math.max(0, Math.min(totalDur, xInside / studioState.timelineZoomPx)));
        resetPlayAnchor(elapsed);

        const activeInfo = getClipAtVideoTime(elapsed);
        if (activeInfo.clip && activeInfo.clip.uid !== studioState.selectedClipUid) {
            studioState.selectedClipUid = activeInfo.clip.uid;
            syncSelectedClipInspector();
            renderInShotTimeline();
        }

        isEnded = false;
        adCard.classList.remove('is-ended');
        liveCue.triggered.clear();
        if (loadedAudioBuffer && !isPaused) playLoadedBufferFrom(elapsed);
        const fmt = getCurrentFormat();
        renderCompositeFrame(previewCtx, fmt.pW, fmt.pH, elapsed, liveCue);
        updateHUD();
        updateInShotPlayheadUI();
        notifyParent('STUDIO_STATE', { selectedClipUid: studioState.selectedClipUid, elapsed });
    }

    inshotScroll.addEventListener('mousedown', e => {
        if (e.target.closest('.trim-handle')) return;
        isScrubbingInShot = true;
        ensureAudio();
        scrubInShotAtClientX(e.clientX);
    });
    window.addEventListener('mousemove', e => {
        if (isScrubbingInShot) scrubInShotAtClientX(e.clientX);
    });
    window.addEventListener('mouseup', () => { isScrubbingInShot = false; });

    function syncSelectedClipInspector() {
        const clip = getSelectedClip();
        if (!clip) return;
        const idx = STORY.clips.findIndex(c => c.uid === clip.uid) + 1;
        const spd = clip.speed || 1.0;
        const labelTag = spd > 1.02 ? 'FAST' : (spd < 0.98 ? 'SLOW' : 'Normal');

        $('selClipHeaderLbl').textContent = `Clip #${idx} Inspector`;
        $('selClipSpdVal').textContent = `${spd.toFixed(2)}x (${labelTag})`;
        $('clipSpeedRange').value = spd;
        if ($('clipTitleInput')) $('clipTitleInput').value = clip.title || '';
        if ($('clipSceneTypeSel')) $('clipSceneTypeSel').value = clip.sceneType;
        if ($('clipCharOverrideSel')) $('clipCharOverrideSel').value = clip.overrideCharacter || '';
        if ($('clipDurRange')) {
            $('clipDurRange').value = clip.srcDuration;
            $('clipDurLbl').textContent = `${Number(clip.srcDuration).toFixed(1)}s`;
        }
        if ($('clipZoomRange')) {
            const z = clip.zoom || 1.0;
            $('clipZoomRange').value = z;
            $('clipZoomLbl').textContent = `${z.toFixed(2)}x`;
        }

        $('clipSpeedPresets').querySelectorAll('.spd-pill').forEach(p => {
            p.classList.toggle('active', Math.abs(parseFloat(p.dataset.spd) - spd) < 0.01);
        });
        notifyParent('STUDIO_STATE', { selectedClipUid: clip.uid, elapsed });
    }

    // =========================================================================
    // 9. COLUMN 3: PER-LINE SUBTITLE EDITOR
    // =========================================================================
    function renderSubtitleLinesEditor() {
        $('lineCountBadge').textContent = `${STORY.beats.length} Lines`;
        subLinesList.innerHTML = '';
        const totalDur = getTotalVideoDuration();

        STORY.beats.forEach((beat, idx) => {
            const row = document.createElement('div');
            row.className = 'sub-row';
            row.dataset.uid = beat.uid;
            if (elapsed >= beat.start && elapsed < beat.end) {
                row.classList.add('is-current');
            }

            row.innerHTML = `
                <div class="sub-row-top">
                    <div class="row-left-grp">
                        <span class="row-idx">#${idx + 1}</span>
                        <button class="seek-line-btn" data-act="seek" title="Jump to this line">▶</button>
                    </div>
                    <div class="shift-grp" title="Shift ONLY this line forward or backward">
                        <button class="sm-btn" data-act="shiftMinus02">-0.2</button>
                        <button class="sm-btn" data-act="shiftMinus01">-0.1</button>
                        <button class="sm-btn" data-act="shiftPlus01">+0.1</button>
                        <button class="sm-btn" data-act="shiftPlus02">+0.2</button>
                    </div>
                    <div class="time-inputs">
                        <input type="number" class="time-num" data-field="start" step="0.1" min="0" max="${totalDur}" value="${beat.start.toFixed(1)}" />
                        <span>–</span>
                        <input type="number" class="time-num" data-field="end" step="0.1" min="0.1" max="${totalDur}" value="${beat.end.toFixed(1)}" />
                    </div>
                    <div style="display:flex; gap:3px;">
                        <button class="sm-btn" style="background:#15803d;" data-act="addBelow" title="Add line below">+</button>
                        <button class="sm-btn del" data-act="delete" title="Delete line">✕</button>
                    </div>
                </div>
                <textarea class="sub-line-txt" rows="2">${escapeHtml(getBeatText(beat))}</textarea>
            `;

            const txtArea = row.querySelector('.sub-line-txt');
            txtArea.addEventListener('input', () => {
                beat.customText = txtArea.value;
                cachedBlob = cachedQuality = null;
                updateDownloadLabel();
                renderInShotTimeline();
                const fmt = getCurrentFormat();
                renderCompositeFrame(previewCtx, fmt.pW, fmt.pH, elapsed, null);
            });

            row.querySelectorAll('.time-num').forEach(inp => {
                inp.addEventListener('change', () => {
                    const val = parseFloat(inp.value);
                    if (!isNaN(val)) {
                        if (inp.dataset.field === 'start') {
                            beat.start = Math.min(totalDur, roundTenth(val));
                            if (beat.end <= beat.start) beat.end = Math.min(totalDur, roundTenth(beat.start + 0.5));
                        } else {
                            beat.end = Math.max(roundTenth(beat.start + 0.2), Math.min(totalDur, roundTenth(val)));
                        }
                        renderSubtitleLinesEditor();
                        renderInShotTimeline();
                        refreshNow();
                    }
                });
            });

            row.addEventListener('click', e => {
                const btn = e.target.closest('button');
                if (!btn) return;
                const act = btn.dataset.act;

                if (act === 'seek') {
                    ensureAudio();
                    elapsed = snapToFrame(Math.min(totalDur - 0.05, beat.start + 0.02));
                    resetPlayAnchor(elapsed);
                    isEnded = false;
                    adCard.classList.remove('is-ended');
                    liveCue.triggered.clear();
                    if (loadedAudioBuffer && !isPaused) playLoadedBufferFrom(elapsed);
                    refreshNow();
                } else if (act === 'shiftMinus' || act === 'shiftMinus02' || act === 'shiftMinus01') {
                    const step = act === 'shiftMinus01' ? -0.1 : -0.2;
                    const delta = Math.max(-beat.start, step);
                    beat.start = roundTenth(beat.start + delta);
                    beat.end = roundTenth(beat.end + delta);
                    renderSubtitleLinesEditor();
                    renderInShotTimeline();
                    refreshNow();
                } else if (act === 'shiftPlus' || act === 'shiftPlus02' || act === 'shiftPlus01') {
                    const step = act === 'shiftPlus01' ? 0.1 : 0.2;
                    const delta = Math.min(totalDur - beat.end, step);
                    beat.start = roundTenth(beat.start + delta);
                    beat.end = roundTenth(beat.end + delta);
                    renderSubtitleLinesEditor();
                    renderInShotTimeline();
                    refreshNow();
                } else if (act === 'addBelow') {
                    const newStart = roundTenth(beat.end);
                    const newEnd = roundTenth(Math.min(totalDur, newStart + 2.0));
                    STORY.beats.splice(idx + 1, 0, {
                        uid: nextUid('b'),
                        start: newStart,
                        end: Math.max(newStart + 0.4, newEnd),
                        hinglish: 'New subtitle line...',
                        hindi: 'New subtitle line...',
                        english: 'New subtitle line...',
                        customText: 'New subtitle line...'
                    });
                    renderSubtitleLinesEditor();
                    renderInShotTimeline();
                    refreshNow();
                } else if (act === 'delete') {
                    STORY.beats.splice(idx, 1);
                    renderSubtitleLinesEditor();
                    renderInShotTimeline();
                    refreshNow();
                }
            });

            subLinesList.appendChild(row);
        });
    }

    function highlightCurrentSubtitleRow() {
        const activeBeat = STORY.beats.find(b => elapsed >= b.start && elapsed < b.end);
        const activeUid = activeBeat ? activeBeat.uid : null;
        subLinesList.querySelectorAll('.sub-row').forEach(el => {
            el.classList.toggle('is-current', el.dataset.uid === activeUid);
        });
    }

    // =========================================================================
    // 10. DOCKED RIGHT-SIDEBAR EDITOR & 3-COLUMN TAB SWITCHING
    // =========================================================================
    function switchStudioTab(tabName) {
        studioState.activeTab = tabName;
        shadow.querySelectorAll('.tab-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.tab === tabName);
        });
        shadow.querySelectorAll('.tab-pane').forEach(p => {
            p.classList.toggle('active', p.id === `pane_${tabName}`);
        });
        if (tabName === 'video') {
            syncSelectedClipInspector();
            renderInShotTimeline();
        }
        if (tabName === 'subtitles') renderSubtitleLinesEditor();
    }

    shadow.querySelectorAll('.tab-btn').forEach(btn => {
        btn.onclick = () => switchStudioTab(btn.dataset.tab);
    });

    function notifyEditorState() {
        const isOpen = studioDrawer.classList.contains('is-open');
        const w = isOpen ? Math.round(studioDrawer.getBoundingClientRect().width) : 0;
        notifyParent('EDITOR_STATE', { open: isOpen, width: w });
    }

    function toggleSettingsPanel(forceState = null) {
        const willOpen = forceState !== null ? forceState : !studioDrawer.classList.contains('is-open');
        studioDrawer.classList.toggle('is-open', willOpen);
        if (drawerResizer) drawerResizer.classList.toggle('is-open', willOpen);

        if (willOpen) {
            syncSelectedClipInspector();
            renderInShotTimeline();
            renderSubtitleLinesEditor();
        }
        notifyEditorState();
    }

    // Drag to resize right-side Editor width (kam/zyada width)
    if (drawerResizer) {
        drawerResizer.addEventListener('mousedown', startEvt => {
            startEvt.preventDefault();
            const startX = startEvt.clientX;
            const startW = studioDrawer.getBoundingClientRect().width;
            drawerResizer.classList.add('dragging');
            const onMove = mv => {
                const delta = startX - mv.clientX;
                const maxW = Math.min(680, Math.round(window.innerWidth * 0.78));
                const nextW = Math.max(250, Math.min(maxW, Math.round(startW + delta)));
                studioDrawer.style.width = `${nextW}px`;
                notifyEditorState();
            };
            const onUp = () => {
                drawerResizer.classList.remove('dragging');
                window.removeEventListener('mousemove', onMove);
                window.removeEventListener('mouseup', onUp);
                renderInShotTimeline();
                notifyEditorState();
            };
            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', onUp);
        });
    }

    window.addEventListener('resize', () => notifyEditorState());

    // =========================================================================
    // 11. UNIVERSAL ISO-BMFF (.MP4) MUXER (H.264 + AAC)
    // =========================================================================
    class StandardMP4Muxer {
        constructor(width, height, fps, durationSec, avcDescription, aacDescription) {
            this.width = width;
            this.height = height;
            this.fps = fps;
            this.durationSec = durationSec;
            this.avcDesc = avcDescription ? new Uint8Array(avcDescription) : new Uint8Array([1, 0x42, 0, 0x2a, 0xff, 0xe1, 0, 0, 1, 0, 0]);
            this.aacDesc = aacDescription ? new Uint8Array(aacDescription) : new Uint8Array([0x12, 0x10]);
            this.videoSamples = [];
            this.audioSamples = [];
        }

        static u32(v) { return new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]); }
        static u24(v) { return new Uint8Array([(v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]); }
        static u16(v) { return new Uint8Array([(v >>> 8) & 0xff, v & 0xff]); }
        static str(s) {
            const out = new Uint8Array(s.length);
            for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
            return out;
        }
        static cat(arrays) {
            const total = arrays.reduce((sum, a) => sum + a.length, 0);
            const out = new Uint8Array(total);
            let off = 0;
            for (const a of arrays) { out.set(a, off); off += a.length; }
            return out;
        }
        static box(type, ...parts) {
            const payload = StandardMP4Muxer.cat(parts);
            return StandardMP4Muxer.cat([StandardMP4Muxer.u32(8 + payload.length), StandardMP4Muxer.str(type), payload]);
        }
        static fullBox(type, version, flags, ...parts) {
            const hdr = new Uint8Array([version, (flags >>> 16) & 0xff, (flags >>> 8) & 0xff, flags & 0xff]);
            return StandardMP4Muxer.box(type, hdr, ...parts);
        }
        static unityMatrix() {
            return StandardMP4Muxer.cat([
                StandardMP4Muxer.u32(0x00010000), StandardMP4Muxer.u32(0), StandardMP4Muxer.u32(0),
                StandardMP4Muxer.u32(0), StandardMP4Muxer.u32(0x00010000), StandardMP4Muxer.u32(0),
                StandardMP4Muxer.u32(0), StandardMP4Muxer.u32(0), StandardMP4Muxer.u32(0x40000000)
            ]);
        }

        addVideoSample(bytes, isKey) { this.videoSamples.push({ data: bytes, isKey: Boolean(isKey) }); }
        addAudioSample(bytes) { this.audioSamples.push({ data: bytes }); }

        buildTrackBox({ trackId, isAudio, timescale, sampleDelta, samples, stsdBox, offsetList }) {
            const totalTicks = samples.length * sampleDelta;
            const durMs = Math.round((totalTicks / timescale) * 1000);

            const tkhd = StandardMP4Muxer.fullBox(
                'tkhd', 0, 3,
                StandardMP4Muxer.u32(0), StandardMP4Muxer.u32(0),
                StandardMP4Muxer.u32(trackId), StandardMP4Muxer.u32(0),
                StandardMP4Muxer.u32(durMs), new Uint8Array(8),
                StandardMP4Muxer.u16(0), StandardMP4Muxer.u16(0),
                StandardMP4Muxer.u16(isAudio ? 0x0100 : 0), StandardMP4Muxer.u16(0),
                StandardMP4Muxer.unityMatrix(),
                StandardMP4Muxer.u32(isAudio ? 0 : ((this.width << 16) >>> 0)),
                StandardMP4Muxer.u32(isAudio ? 0 : ((this.height << 16) >>> 0))
            );

            const mdhd = StandardMP4Muxer.fullBox(
                'mdhd', 0, 0,
                StandardMP4Muxer.u32(0), StandardMP4Muxer.u32(0),
                StandardMP4Muxer.u32(timescale), StandardMP4Muxer.u32(totalTicks),
                StandardMP4Muxer.u16(0x55c4), StandardMP4Muxer.u16(0)
            );

            const hdlr = StandardMP4Muxer.fullBox(
                'hdlr', 0, 0,
                StandardMP4Muxer.u32(0),
                StandardMP4Muxer.str(isAudio ? 'soun' : 'vide'),
                new Uint8Array(12),
                StandardMP4Muxer.str(isAudio ? 'SoundHandler\0' : 'VideoHandler\0')
            );

            const mediaHeader = isAudio
                ? StandardMP4Muxer.fullBox('smhd', 0, 0, StandardMP4Muxer.u16(0), StandardMP4Muxer.u16(0))
                : StandardMP4Muxer.fullBox('vmhd', 0, 1, StandardMP4Muxer.u16(0), new Uint8Array(6));

            const dref = StandardMP4Muxer.fullBox('dref', 0, 0, StandardMP4Muxer.u32(1), StandardMP4Muxer.fullBox('url ', 0, 1));
            const dinf = StandardMP4Muxer.box('dinf', dref);
            const stts = StandardMP4Muxer.fullBox('stts', 0, 0, StandardMP4Muxer.u32(1), StandardMP4Muxer.u32(samples.length), StandardMP4Muxer.u32(sampleDelta));

            const stblChildren = [stsdBox, stts];
            if (!isAudio) {
                const keyIndices = [];
                samples.forEach((s, idx) => { if (s.isKey) keyIndices.push(StandardMP4Muxer.u32(idx + 1)); });
                if (!keyIndices.length) keyIndices.push(StandardMP4Muxer.u32(1));
                stblChildren.push(StandardMP4Muxer.fullBox('stss', 0, 0, StandardMP4Muxer.u32(keyIndices.length), ...keyIndices));
            }

            const stsc = StandardMP4Muxer.fullBox('stsc', 0, 0, StandardMP4Muxer.u32(1), StandardMP4Muxer.u32(1), StandardMP4Muxer.u32(1), StandardMP4Muxer.u32(1));
            const stsz = StandardMP4Muxer.fullBox('stsz', 0, 0, StandardMP4Muxer.u32(0), StandardMP4Muxer.u32(samples.length), ...samples.map(s => StandardMP4Muxer.u32(s.data.length)));
            const stco = StandardMP4Muxer.fullBox('stco', 0, 0, StandardMP4Muxer.u32(offsetList.length), ...offsetList.map(o => StandardMP4Muxer.u32(o)));

            stblChildren.push(stsc, stsz, stco);
            const stbl = StandardMP4Muxer.box('stbl', ...stblChildren);
            const minf = StandardMP4Muxer.box('minf', mediaHeader, dinf, stbl);
            const mdia = StandardMP4Muxer.box('mdia', mdhd, hdlr, minf);
            return StandardMP4Muxer.box('trak', tkhd, mdia);
        }

        finalizeBlob() {
            const ftyp = StandardMP4Muxer.box(
                'ftyp',
                StandardMP4Muxer.str('isom'), StandardMP4Muxer.u32(512),
                StandardMP4Muxer.str('isom'), StandardMP4Muxer.str('iso2'), StandardMP4Muxer.str('avc1'), StandardMP4Muxer.str('mp41')
            );

            const avcC = StandardMP4Muxer.box('avcC', this.avcDesc);
            const avc1 = StandardMP4Muxer.box(
                'avc1',
                new Uint8Array(6), StandardMP4Muxer.u16(1), new Uint8Array(16),
                StandardMP4Muxer.u16(this.width), StandardMP4Muxer.u16(this.height),
                StandardMP4Muxer.u32(0x00480000), StandardMP4Muxer.u32(0x00480000),
                StandardMP4Muxer.u32(0), StandardMP4Muxer.u16(1), new Uint8Array(32),
                StandardMP4Muxer.u16(0x0018), StandardMP4Muxer.u16(0xffff),
                avcC
            );
            const videoStsd = StandardMP4Muxer.fullBox('stsd', 0, 0, StandardMP4Muxer.u32(1), avc1);

            const asc = this.aacDesc;
            const esdsPayload = StandardMP4Muxer.cat([
                new Uint8Array([0x03, 23 + asc.length]),
                StandardMP4Muxer.u16(0x0001), new Uint8Array([0x00]),
                new Uint8Array([0x04, 15 + asc.length, 0x40, 0x15]),
                StandardMP4Muxer.u24(0x001800), StandardMP4Muxer.u32(128000), StandardMP4Muxer.u32(128000),
                new Uint8Array([0x05, asc.length]), asc,
                new Uint8Array([0x06, 0x01, 0x02])
            ]);
            const esds = StandardMP4Muxer.fullBox('esds', 0, 0, esdsPayload);
            const mp4a = StandardMP4Muxer.box(
                'mp4a',
                new Uint8Array(6), StandardMP4Muxer.u16(1), new Uint8Array(8),
                StandardMP4Muxer.u16(2), StandardMP4Muxer.u16(16),
                StandardMP4Muxer.u16(0), StandardMP4Muxer.u16(0),
                StandardMP4Muxer.u32((44100 << 16) >>> 0),
                esds
            );
            const audioStsd = StandardMP4Muxer.fullBox('stsd', 0, 0, StandardMP4Muxer.u32(1), mp4a);

            const mdatChunks = [];
            let relOffset = 0;
            const videoOffsets = [];
            const audioOffsets = [];

            this.videoSamples.forEach(s => { videoOffsets.push(relOffset); mdatChunks.push(s.data); relOffset += s.data.length; });
            this.audioSamples.forEach(s => { audioOffsets.push(relOffset); mdatChunks.push(s.data); relOffset += s.data.length; });

            const buildMoov = (baseMdatDataOffset) => {
                const durMs = Math.round((this.videoSamples.length / this.fps) * 1000);
                const mvhd = StandardMP4Muxer.fullBox(
                    'mvhd', 0, 0,
                    StandardMP4Muxer.u32(0), StandardMP4Muxer.u32(0),
                    StandardMP4Muxer.u32(1000), StandardMP4Muxer.u32(durMs),
                    StandardMP4Muxer.u32(0x00010000), StandardMP4Muxer.u16(0x0100),
                    new Uint8Array(10), StandardMP4Muxer.unityMatrix(),
                    new Uint8Array(24), StandardMP4Muxer.u32(this.audioSamples.length > 0 ? 3 : 2)
                );

                const vTrak = this.buildTrackBox({
                    trackId: 1, isAudio: false, timescale: 30000,
                    sampleDelta: Math.round(30000 / this.fps),
                    samples: this.videoSamples, stsdBox: videoStsd,
                    offsetList: videoOffsets.map(o => baseMdatDataOffset + o)
                });

                const tracks = [mvhd, vTrak];
                if (this.audioSamples.length > 0) {
                    const aTrak = this.buildTrackBox({
                        trackId: 2, isAudio: true, timescale: 44100,
                        sampleDelta: 1024, samples: this.audioSamples, stsdBox: audioStsd,
                        offsetList: audioOffsets.map(o => baseMdatDataOffset + o)
                    });
                    tracks.push(aTrak);
                }
                return StandardMP4Muxer.box('moov', ...tracks);
            };

            const dummyMoov = buildMoov(0);
            const mdatDataStart = ftyp.length + dummyMoov.length + 8;
            const finalMoov = buildMoov(mdatDataStart);
            const mdatHeader = StandardMP4Muxer.cat([StandardMP4Muxer.u32(8 + relOffset), StandardMP4Muxer.str('mdat')]);

            return new Blob([ftyp, finalMoov, mdatHeader, ...mdatChunks], { type: 'video/mp4' });
        }
    }

    // =========================================================================
    // 12. EXPORT PIPELINE
    // =========================================================================
    let selectedQuality = '1080p', cachedBlob = null, cachedQuality = null, recordedExt = 'mp4', isExporting = false;

    async function exportWithWebCodecsMP4(qKey) {
        if (typeof window.VideoEncoder !== 'function' || typeof window.VideoFrame !== 'function') return null;
        if (qKey === '4k' && !isHardware4KSupported()) {
            throw new Error('4K WebGL2 rendering requires GPU MAX_TEXTURE_SIZE >= 3840. Please export at 1080p or 720p.');
        }
        const preset = getQualityConfig(qKey);
        const totalDur = getTotalVideoDuration();
        const totalFrames = Math.max(1, Math.round(totalDur * STORY.fps));

        const h264Candidates = qKey === '4k'
            ? ['avc1.420033', 'avc1.4d0033', 'avc1.640033']
            : ['avc1.42002a', 'avc1.4d002a', 'avc1.64002a', 'avc1.42001f'];

        let chosenVideoConfig = null;
        for (const codec of h264Candidates) {
            const cfg = { codec, width: preset.width, height: preset.height, bitrate: preset.bitrate, framerate: STORY.fps, avc: { format: 'avc' } };
            try {
                const sup = await VideoEncoder.isConfigSupported(cfg);
                if (sup && sup.supported) { chosenVideoConfig = cfg; break; }
            } catch (e) {}
        }
        if (!chosenVideoConfig) return null;

        notifyParent('EXPORT_PROGRESS', { pct: 5, text: 'Preparing audio track...' });
        const offlineAudioBuf = await renderFullOfflineAudioBuffer(44100);

        let avcDescription = null, aacDescription = null;
        const encodedVideo = [], encodedAudio = [];
        let encodeError = null;

        if (typeof window.AudioEncoder === 'function' && typeof window.AudioData === 'function') {
            const aacCfg = { codec: 'mp4a.40.2', sampleRate: 44100, numberOfChannels: 2, bitrate: 128000 };
            try {
                const aSup = await AudioEncoder.isConfigSupported(aacCfg);
                if (aSup && aSup.supported) {
                    const aEnc = new AudioEncoder({
                        output: (chunk, meta) => {
                            if (meta && meta.decoderConfig && meta.decoderConfig.description && !aacDescription) {
                                aacDescription = meta.decoderConfig.description;
                            }
                            const bytes = new Uint8Array(chunk.byteLength);
                            chunk.copyTo(bytes);
                            encodedAudio.push(bytes);
                        },
                        error: err => { encodeError = err; }
                    });
                    aEnc.configure(aacCfg);

                    const ch0 = offlineAudioBuf.getChannelData(0);
                    const ch1 = offlineAudioBuf.numberOfChannels > 1 ? offlineAudioBuf.getChannelData(1) : ch0;
                    const frameSize = 1024;
                    for (let offset = 0; offset + frameSize <= ch0.length && !encodeError; offset += frameSize) {
                        const planar = new Float32Array(frameSize * 2);
                        planar.set(ch0.subarray(offset, offset + frameSize), 0);
                        planar.set(ch1.subarray(offset, offset + frameSize), frameSize);
                        const ad = new AudioData({
                            format: 'f32-planar', sampleRate: 44100, numberOfFrames: frameSize,
                            numberOfChannels: 2, timestamp: Math.round((offset / 44100) * 1_000_000), data: planar
                        });
                        aEnc.encode(ad); ad.close();
                    }
                    await aEnc.flush(); aEnc.close();
                }
            } catch (e) {}
        }

        const vEnc = new VideoEncoder({
            output: (chunk, meta) => {
                if (meta && meta.decoderConfig && meta.decoderConfig.description && !avcDescription) {
                    avcDescription = meta.decoderConfig.description;
                }
                const bytes = new Uint8Array(chunk.byteLength);
                chunk.copyTo(bytes);
                encodedVideo.push({ bytes, isKey: chunk.type === 'key' });
            },
            error: err => { encodeError = err; }
        });
        vEnc.configure(chosenVideoConfig);

        exportCanvas.width = preset.width; exportCanvas.height = preset.height;
        const frameDurationUs = Math.round(1_000_000 / STORY.fps);

        const exportScale = qKey === '4k' ? (preset.width / Math.max(1, getCurrentFormat().vW)) : (preset.width / Math.max(1, getCurrentFormat().vW));
        for (let f = 0; f < totalFrames && !encodeError; f++) {
            while (vEnc.encodeQueueSize > 8) await new Promise(r => setTimeout(r, 4));
            const frameT = f / STORY.fps;
            let sBmp = null;
            if (USE_SANDBOX_RENDERER && sandboxReady && !sandboxBroken) {
                const info = getClipAtVideoTime(frameT);
                const c = info.clip;
                const localSrcTime = c.srcStart + info.offsetInPlay * (c.speed || 1.0);
                const isSpk = STORY.beats.some(b => frameT >= b.start && frameT < b.end);
                const mOpen = isSpk && ((frameT * 7.5) % 1 > 0.42);
                const transType = String(c.transition || 'crossfade');
                const transDur = 0.30;
                const transOpts = (info.prevClip && transType !== 'cut' && info.offsetInPlay < transDur)
                    ? {
                        prevScene: {
                            sceneType: info.prevClip.sceneType,
                            lt: info.prevClip.srcStart + info.prevClip.srcDuration,
                            clipSrcDur: info.prevClip.srcStart + info.prevClip.srcDuration,
                            zoom: info.prevClip.zoom || 1.0
                        },
                        transType,
                        transFrac: Math.max(0, Math.min(1, info.offsetInPlay / transDur))
                    }
                    : null;
                sBmp = await awaitSandboxFrameBitmap(c.sceneType, localSrcTime, c.srcStart + c.srcDuration, c.zoom || 1.0, exportScale, isSpk, mOpen, transOpts, c.overrideCharacter || '');
            }
            try {
                renderCompositeFrame(exportCtx, preset.width, preset.height, frameT, null, sBmp);
            } catch (frameErr) {
                // Single-frame guard so export never stalls
            } finally {
                if (sBmp && typeof sBmp.close === 'function') sBmp.close();
            }
            const vf = new VideoFrame(exportCanvas, { timestamp: f * frameDurationUs, duration: frameDurationUs });
            vEnc.encode(vf, { keyFrame: f % 30 === 0 });
            vf.close();

            if (f % 15 === 0 || f === totalFrames - 1) {
                const pct = Math.min(100, Math.round(((f + 1) / totalFrames) * 100));
                const label = `Encoding MP4 (${studioState.aspectRatio} • ${qKey.toUpperCase()}): ${pct}%`;
                notifyParent('EXPORT_PROGRESS', { pct, text: label });
                await new Promise(r => setTimeout(r, 0));
            }
        }

        await vEnc.flush(); vEnc.close();
        if (encodeError || encodedVideo.length === 0) return null;

        const muxer = new StandardMP4Muxer(preset.width, preset.height, STORY.fps, totalDur, avcDescription, aacDescription);
        encodedVideo.forEach(v => muxer.addVideoSample(v.bytes, v.isKey));
        encodedAudio.forEach(a => muxer.addAudioSample(a));
        recordedExt = 'mp4';
        return muxer.finalizeBlob();
    }

    async function exportWithMediaRecorderFallback(qKey) {
        const preset = getQualityConfig(qKey);
        const totalDur = getTotalVideoDuration();
        exportCanvas.width = preset.width; exportCanvas.height = preset.height;

        ensureAudio();
        const dest = audioCtx.createMediaStreamDestination();
        const offlineBuf = await renderFullOfflineAudioBuffer(44100);
        const audioSrc = audioCtx.createBufferSource();
        audioSrc.buffer = offlineBuf; audioSrc.connect(dest);

        const videoStream = exportCanvas.captureStream(0);
        const videoTrack = videoStream.getVideoTracks()[0];
        const canManualPush = Boolean(videoTrack && typeof videoTrack.requestFrame === 'function');
        const activeStream = canManualPush ? videoStream : exportCanvas.captureStream(STORY.fps);
        const combined = new MediaStream([...activeStream.getVideoTracks(), ...dest.stream.getAudioTracks()]);
        const mimeCandidates = [
            'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
            'video/mp4',
            'video/webm;codecs=vp9,opus',
            'video/webm;codecs=vp8,opus',
            'video/webm'
        ];
        const chosenMime = (typeof MediaRecorder.isTypeSupported === 'function')
            ? (mimeCandidates.find(m => MediaRecorder.isTypeSupported(m)) || '')
            : '';
        recordedExt = chosenMime.includes('mp4') ? 'mp4' : 'webm';

        const recOpts = { videoBitsPerSecond: preset.bitrate, audioBitsPerSecond: 128000 };
        if (chosenMime) recOpts.mimeType = chosenMime;
        const recorder = new MediaRecorder(combined, recOpts);
        const chunks = [];
        recorder.ondataavailable = e => { if (e.data && e.data.size > 0) chunks.push(e.data); };
        const stopped = new Promise(r => { recorder.onstop = r; });

        if (USE_SANDBOX_RENDERER && sandboxReady && !sandboxBroken) {
            const first = getClipAtVideoTime(0).clip;
            const sBmp0 = await awaitSandboxFrameBitmap(first.sceneType, first.srcStart, first.srcStart + first.srcDuration, first.zoom || 1.0, 2, false, false);
            try { renderCompositeFrame(exportCtx, preset.width, preset.height, 0, null, sBmp0); } catch (e) {} finally { if (sBmp0 && sBmp0.close) sBmp0.close(); }
        } else {
            try { renderCompositeFrame(exportCtx, preset.width, preset.height, 0, null); } catch (e) {}
        }
        if (canManualPush) videoTrack.requestFrame();
        recorder.start(500);
        const audioStartTime = audioCtx.currentTime;
        audioSrc.start(audioStartTime);

        const totalFrames = Math.max(1, Math.round(totalDur * STORY.fps));
        let lastFrameIdx = -1;
        let frameBusy = false;
        await new Promise(resolve => {
            const timerId = setInterval(async () => {
                const el = Math.max(0, audioCtx.currentTime - audioStartTime);
                const clamped = Math.min(totalDur, el);
                const fIdx = Math.min(totalFrames - 1, Math.floor(clamped * STORY.fps));
                if (fIdx !== lastFrameIdx && !frameBusy) {
                    frameBusy = true;
                    lastFrameIdx = fIdx;
                    const frameT = fIdx / STORY.fps;
                    let sBmp = null;
                    try {
                        if (USE_SANDBOX_RENDERER && sandboxReady && !sandboxBroken) {
                            const info = getClipAtVideoTime(frameT);
                            const c = info.clip;
                            const localSrcTime = c.srcStart + info.offsetInPlay * (c.speed || 1.0);
                            const isSpk = STORY.beats.some(b => frameT >= b.start && frameT < b.end);
                            const mOpen = isSpk && ((frameT * 7.5) % 1 > 0.42);
                            sBmp = await awaitSandboxFrameBitmap(c.sceneType, localSrcTime, c.srcStart + c.srcDuration, c.zoom || 1.0, 2, isSpk, mOpen);
                        }
                        renderCompositeFrame(exportCtx, preset.width, preset.height, frameT, null, sBmp);
                    } catch (e) {
                    } finally {
                        if (sBmp && typeof sBmp.close === 'function') sBmp.close();
                        frameBusy = false;
                    }
                    if (canManualPush) videoTrack.requestFrame();
                    const pct = Math.min(100, Math.round(((fIdx + 1) / totalFrames) * 100));
                    const label = `Recording ${recordedExt.toUpperCase()} (${studioState.aspectRatio} • ${qKey.toUpperCase()}): ${pct}%`;
                    notifyParent('EXPORT_PROGRESS', { pct, text: label });
                }
                if (el >= totalDur) {
                    clearInterval(timerId);
                    resolve();
                }
            }, Math.floor(1000 / STORY.fps));
        });

        await new Promise(r => setTimeout(r, 150));
        try { audioSrc.stop(); } catch (e) {}
        recorder.stop(); await stopped;
        activeStream.getTracks().forEach(t => t.stop());
        return new Blob(chunks, { type: chosenMime || (recordedExt === 'mp4' ? 'video/mp4' : 'video/webm') });
    }

    function verifyVideoBlobPlayable(blob) {
        const totalDur = getTotalVideoDuration();
        return new Promise(resolve => {
            const testUrl = URL.createObjectURL(blob);
            const v = document.createElement('video');
            v.preload = 'auto'; v.muted = true; v.playsInline = true;
            let done = false;
            const finish = (ok, info) => { if (done) return; done = true; URL.revokeObjectURL(testUrl); resolve({ ok, info }); };
            v.onloadedmetadata = () => finish(v.videoWidth > 0, `${v.videoWidth}×${v.videoHeight} • ${totalDur.toFixed(1)}s • 30 FPS`);
            v.onerror = () => finish(false, 'Decoder check failed');
            setTimeout(() => finish(blob.size > 20_000, `${totalDur.toFixed(1)}s`), 2500);
            v.src = testUrl;
        });
    }

    async function exportStoryVideo(qKey) {
        if (isExporting) return null;
        isExporting = true;
        $('replayBtn').disabled = true;
        stopLoadedBufferPlayback();
        try {
            let blob = await exportWithWebCodecsMP4(qKey);
            let engineName = 'Standard H.264+AAC MP4';
            if (!blob) { engineName = 'WebM Fallback'; blob = await exportWithMediaRecorderFallback(qKey); }
            if (!blob || blob.size < 15_000) throw new Error('Generated file is empty.');

            const check = await verifyVideoBlobPlayable(blob);
            const mb = (blob.size / 1048576).toFixed(1);
            const msg = check.ok ? `✓ Ready (${engineName}): ${check.info} • ${mb} MB` : `⚠ ${check.info}`;
            cachedBlob = blob; cachedQuality = qKey;
            lastExportMsg = msg;
            return blob;
        } catch (err) {
            const errMsg = `Export Error: ${err.message || 'Encoding failed'}`;
            notifyParent('EXPORT_ERROR', { message: errMsg });
            return null;
        } finally {
            exportCanvas.width = exportCanvas.height = 2;
            isExporting = false;
            $('replayBtn').disabled = false;
            updateDownloadLabel();
        }
    }

    function saveBlobToDisk(blob, qKey) {
        const totalDur = getTotalVideoDuration().toFixed(1);
        const safeSlug = String(STORY.id || 'video').replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 32);
        const ratioSlug = studioState.aspectRatio.replace(':', 'x');
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.style.display = 'none'; a.href = url;
        a.download = `${safeSlug}-${ratioSlug}-${studioState.lang}-${totalDur}s-${qKey}.${recordedExt}`;
        document.body.appendChild(a); a.click();
        setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 20000);
    }

    function downloadSRTFile() {
        const blob = new Blob([generateSRTString()], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = `subtitles-${studioState.lang}.srt`;
        document.body.appendChild(a); a.click();
        setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 10000);
    }

    // =========================================================================
    // 13. UI CONTROLS & INSHOT TOOLBAR ACTIONS
    // =========================================================================
    let isPaused = false, isEnded = false, isAlive = true, elapsed = 0;
    let playAnchorWallMs = performance.now(), playAnchorVideoSec = 0;
    const liveCue = { triggered: new Set() };

    function resetPlayAnchor(sec = elapsed) {
        playAnchorVideoSec = Math.max(0, sec);
        playAnchorWallMs = performance.now();
    }

    function setQuality(q) {
        if (isExporting) return;
        selectedQuality = q;
        updateDownloadLabel();
    }

    function updateDownloadLabel() {
        // Export triggered from parent header
    }

    function syncAllDurationLabels() {
        const totalDur = getTotalVideoDuration();
        $('hdrDurationPill').textContent = `${studioState.aspectRatio} • ${totalDur.toFixed(1)}s`;
    }

    function refreshNow() {
        cachedBlob = cachedQuality = null;
        const totalDur = getTotalVideoDuration();
        if (elapsed > totalDur) elapsed = totalDur;
        syncAllDurationLabels();
        updateDownloadLabel();
        const fmt = getCurrentFormat();
        renderCompositeFrame(previewCtx, fmt.pW, fmt.pH, elapsed, null);
        updateHUD();
        updateInShotPlayheadUI();
        highlightCurrentSubtitleRow();
    }

    $('aspectRatioSel').onchange = e => {
        const val = e.target.value;
        if (FORMAT_PRESETS[val]) {
            studioState.aspectRatio = val;
            applyAspectRatioUI();
            refreshNow();
            notifyParent('ASPECT_CHANGED', { aspectRatio: val });
        }
    };

    $('loadAudioTabBtn').onclick = e => { e.stopPropagation(); $('audioFileInput').click(); };
    $('clearAudioBtn').onclick = () => {
        stopLoadedBufferPlayback();
        loadedAudioBuffer = null;
        waveformPeaks = null;
        deleteAudioFromIdb(STORY.id || 'default');
        $('audioSourceStatus').textContent = 'Active: Built-in Voice + Foley SFX';
        renderInShotTimeline();
        refreshNow();
    };

    $('audioFileInput').onchange = e => {
        const file = e.target.files && e.target.files[0];
        if (file) loadAudioOrVideoFile(file);
        e.target.value = '';
    };

    adCard.addEventListener('dragover', e => { e.preventDefault(); adCard.classList.add('drag-over'); });
    adCard.addEventListener('dragleave', () => adCard.classList.remove('drag-over'));
    adCard.addEventListener('drop', e => {
        e.preventDefault(); adCard.classList.remove('drag-over');
        const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (file) loadAudioOrVideoFile(file);
    });

    $('drawerCloseBtn').onclick = e => { e.stopPropagation(); toggleSettingsPanel(false); };
    $('drawerPlayPauseBtn').onclick = () => {
        if (isEnded) replayVideo();
        else togglePause();
    };
    $('drawerReplayBtn').onclick = () => replayVideo();
    $('tlZoomOutBtn').onclick = () => {
        studioState.timelineZoomPx = Math.max(16, studioState.timelineZoomPx - 10);
        renderInShotTimeline();
    };
    $('tlZoomInBtn').onclick = () => {
        studioState.timelineZoomPx = Math.min(120, studioState.timelineZoomPx + 10);
        renderInShotTimeline();
    };

    $('clipTitleInput').oninput = e => {
        const clip = getSelectedClip();
        if (!clip) return;
        clip.title = e.target.value;
        renderInShotTimeline();
    };
    $('clipSceneTypeSel').onchange = e => {
        const clip = getSelectedClip();
        if (!clip) return;
        clip.sceneType = e.target.value;
        renderInShotTimeline();
        refreshNow();
    };
    if ($('clipCharOverrideSel')) {
        $('clipCharOverrideSel').onchange = e => {
            const clip = getSelectedClip();
            if (!clip) return;
            clip.overrideCharacter = e.target.value || '';
            cachedBlob = cachedQuality = null;
            updateDownloadLabel();
            refreshNow();
        };
    }
    $('clipDurRange').oninput = e => {
        const clip = getSelectedClip();
        if (!clip) return;
        const spd = Math.max(0.25, clip.speed || 1.0);
        const otherPlay = STORY.clips.reduce((acc, cl) => acc + (cl.uid === clip.uid ? 0 : getClipPlayDuration(cl)), 0);
        const maxSrc = Math.max(0.5, (MAX_TOTAL_DURATION - otherPlay) * spd);
        clip.srcDuration = Math.max(0.5, Math.min(20.0, maxSrc, roundTenth(parseFloat(e.target.value))));
        $('clipDurLbl').textContent = `${clip.srcDuration.toFixed(1)}s`;
        renderInShotTimeline();
        refreshNow();
    };
    $('clipZoomRange').oninput = e => {
        const clip = getSelectedClip();
        if (!clip) return;
        clip.zoom = Math.max(1.0, Math.min(1.45, parseFloat(e.target.value)));
        $('clipZoomLbl').textContent = `${clip.zoom.toFixed(2)}x`;
        refreshNow();
    };

    $('toolSplitBtn').onclick = () => {
        const info = getClipAtVideoTime(elapsed);
        const c = info.clip;
        if (!c) return;
        const pDur = getClipPlayDuration(c);
        if (info.offsetInPlay <= 0.25 || pDur - info.offsetInPlay <= 0.25) return;

        const spd = c.speed || 1.0;
        const leftSrcDur = roundTenth(info.offsetInPlay * spd);
        const rightSrcDur = roundTenth(c.srcDuration - leftSrcDur);
        if (leftSrcDur < 0.2 || rightSrcDur < 0.2) return;

        const rightClip = {
            uid: nextUid('c'),
            sceneType: c.sceneType,
            title: `${c.title.replace(/ \(Part \d+\)$/, '')} (Part 2)`,
            srcStart: roundTenth(c.srcStart + leftSrcDur),
            srcDuration: rightSrcDur,
            speed: spd,
            zoom: c.zoom || 1.0
        };
        c.srcDuration = leftSrcDur;
        STORY.clips.splice(info.index + 1, 0, rightClip);
        studioState.selectedClipUid = rightClip.uid;

        syncSelectedClipInspector();
        renderInShotTimeline();
        refreshNow();
    };

    $('toolDupBtn').onclick = () => {
        const sel = getSelectedClip();
        if (!sel) return;
        const curTotal = STORY.clips.reduce((acc, cl) => acc + getClipPlayDuration(cl), 0);
        const availPlay = MAX_TOTAL_DURATION - curTotal;
        if (availPlay < 0.5) return;
        const idx = STORY.clips.findIndex(c => c.uid === sel.uid);
        const spd = sel.speed || 1.0;
        const copy = {
            uid: nextUid('c'),
            sceneType: sel.sceneType,
            title: `${sel.title} (Copy)`,
            srcStart: sel.srcStart,
            srcDuration: Math.min(sel.srcDuration, roundTenth(availPlay * spd)),
            speed: spd,
            zoom: sel.zoom || 1.0,
            char1: sel.char1,
            char2: sel.char2
        };
        STORY.clips.splice(idx + 1, 0, copy);
        studioState.selectedClipUid = copy.uid;
        syncSelectedClipInspector();
        renderInShotTimeline();
        refreshNow();
    };

    $('toolMoveLeftBtn').onclick = () => {
        const idx = STORY.clips.findIndex(c => c.uid === studioState.selectedClipUid);
        if (idx > 0) {
            const tmp = STORY.clips[idx - 1];
            STORY.clips[idx - 1] = STORY.clips[idx];
            STORY.clips[idx] = tmp;
            renderInShotTimeline();
            refreshNow();
        }
    };
    $('toolMoveRightBtn').onclick = () => {
        const idx = STORY.clips.findIndex(c => c.uid === studioState.selectedClipUid);
        if (idx >= 0 && idx < STORY.clips.length - 1) {
            const tmp = STORY.clips[idx + 1];
            STORY.clips[idx + 1] = STORY.clips[idx];
            STORY.clips[idx] = tmp;
            renderInShotTimeline();
            refreshNow();
        }
    };
    $('toolDeleteBtn').onclick = () => {
        if (STORY.clips.length <= 1) return;
        const idx = STORY.clips.findIndex(c => c.uid === studioState.selectedClipUid);
        if (idx >= 0) {
            STORY.clips.splice(idx, 1);
            const nextSel = STORY.clips[Math.min(idx, STORY.clips.length - 1)];
            studioState.selectedClipUid = nextSel.uid;
            syncSelectedClipInspector();
            renderInShotTimeline();
            refreshNow();
        }
    };

    function applySpeedToSelectedClip(newSpd) {
        const clip = getSelectedClip();
        if (!clip) return;
        clip.speed = Math.max(0.5, Math.min(2.0, Math.round(newSpd * 100) / 100));
        syncSelectedClipInspector();
        renderInShotTimeline();
        refreshNow();
    }

    $('clipSpeedRange').oninput = e => applySpeedToSelectedClip(parseFloat(e.target.value));
    $('clipSpeedPresets').addEventListener('click', e => {
        const btn = e.target.closest('.spd-pill');
        if (btn) applySpeedToSelectedClip(parseFloat(btn.dataset.spd));
    });
    $('applySpeedAllBtn').onclick = () => {
        const sel = getSelectedClip();
        const spd = sel ? (sel.speed || 1.0) : 1.0;
        STORY.clips.forEach(c => { c.speed = spd; });
        syncSelectedClipInspector();
        renderInShotTimeline();
        refreshNow();
    };

    $('addClipBtn').onclick = () => {
        const curTotal = STORY.clips.reduce((acc, cl) => acc + getClipPlayDuration(cl), 0);
        const availPlay = MAX_TOTAL_DURATION - curTotal;
        if (availPlay < 0.5) return;
        const typeKey = $('addSceneTypeSel').value;
        const tpl = SCENE_TEMPLATES[typeKey] || Object.values(SCENE_TEMPLATES)[0] || { label: 'Scene', defaultDur: 4.0 };
        const newClip = {
            uid: nextUid('c'),
            sceneType: typeKey,
            title: tpl.label,
            srcStart: 0.0,
            srcDuration: Math.min(tpl.defaultDur, roundTenth(availPlay)),
            speed: 1.0,
            zoom: 1.0
        };
        const selIdx = STORY.clips.findIndex(c => c.uid === studioState.selectedClipUid);
        const insertAt = selIdx >= 0 ? selIdx + 1 : STORY.clips.length;
        STORY.clips.splice(insertAt, 0, newClip);
        studioState.selectedClipUid = newClip.uid;
        syncSelectedClipInspector();
        renderInShotTimeline();
        refreshNow();
    };

    $('audioVolRange').oninput = e => {
        studioState.audioVolume = +e.target.value;
        $('volValLbl').textContent = `${studioState.audioVolume}%`;
        updateLiveAudioGain();
        cachedBlob = cachedQuality = null;
        updateDownloadLabel();
    };

    const setAudioOffset = val => {
        studioState.audioOffset = Math.max(-5.0, Math.min(5.0, Math.round(val * 10) / 10));
        $('audOffsetRange').value = studioState.audioOffset;
        $('audOffsetLbl').textContent = `${studioState.audioOffset > 0 ? '+' : ''}${studioState.audioOffset.toFixed(1)}s`;
        if (loadedAudioBuffer && !isPaused && !isEnded) playLoadedBufferFrom(elapsed);
        renderInShotTimeline();
        cachedBlob = cachedQuality = null;
        updateDownloadLabel();
    };
    $('audOffsetRange').oninput = e => setAudioOffset(parseFloat(e.target.value));
    $('audOffsetMinus').onclick = () => setAudioOffset(studioState.audioOffset - 0.2);
    $('audOffsetPlus').onclick = () => setAudioOffset(studioState.audioOffset + 0.2);

    $('audTrimRange').oninput = e => {
        studioState.audioTrimStart = Math.max(0, Math.min(15.0, parseFloat(e.target.value)));
        $('audTrimLbl').textContent = `${studioState.audioTrimStart.toFixed(1)}s`;
        if (loadedAudioBuffer && !isPaused && !isEnded) playLoadedBufferFrom(elapsed);
        renderInShotTimeline();
        cachedBlob = cachedQuality = null;
        updateDownloadLabel();
    };

    $('audioEnableChk').onchange = e => {
        studioState.audioEnabled = e.target.checked;
        if (!studioState.audioEnabled) stopLoadedBufferPlayback();
        else if (!isPaused && !isEnded) playLoadedBufferFrom(elapsed);
        cachedBlob = cachedQuality = null;
        updateDownloadLabel();
    };
    if ($('sfxVolRange')) {
        $('sfxVolRange').oninput = e => {
            studioState.sfxVolume = +e.target.value;
            if ($('sfxVolLbl')) $('sfxVolLbl').textContent = `${studioState.sfxVolume}%`;
            cachedBlob = cachedQuality = null;
            updateDownloadLabel();
        };
    }
    if ($('musicMoodSel')) {
        $('musicMoodSel').value = studioState.musicMood || 'mystery';
        $('musicMoodSel').onchange = e => {
            studioState.musicMood = e.target.value;
            lastMusicPulseBucket = -1;
            cachedBlob = cachedQuality = null;
            updateDownloadLabel();
        };
    }
    if ($('musicVolRange')) {
        $('musicVolRange').oninput = e => {
            studioState.musicVolume = +e.target.value;
            if ($('musicVolLbl')) $('musicVolLbl').textContent = `${studioState.musicVolume}%`;
            cachedBlob = cachedQuality = null;
            updateDownloadLabel();
        };
    }
    $('sfxEnableChk').onchange = e => {
        studioState.sfxEnabled = e.target.checked;
        cachedBlob = cachedQuality = null;
        updateDownloadLabel();
    };
    if ($('musicEnableChk')) {
        $('musicEnableChk').onchange = e => {
            studioState.musicEnabled = e.target.checked;
            lastMusicPulseBucket = -1;
            cachedBlob = cachedQuality = null;
            updateDownloadLabel();
        };
    }

    if ($('toggleFloatPanelBtn')) {
        $('toggleFloatPanelBtn').onclick = () => {
            studioState.isFloatingPanel = !studioState.isFloatingPanel;
            studioDrawer.classList.toggle('is-floating', studioState.isFloatingPanel);
            if (!studioState.isFloatingPanel) {
                studioDrawer.style.left = '';
                studioDrawer.style.top = '';
                studioDrawer.style.right = '';
            }
            notifyEditorState();
        };
    }

    if (drawerDragHeader) {
        drawerDragHeader.addEventListener('mousedown', startEvt => {
            if (!studioState.isFloatingPanel || startEvt.target.closest('button')) return;
            startEvt.preventDefault();
            const rect = studioDrawer.getBoundingClientRect();
            const offX = startEvt.clientX - rect.left;
            const offY = startEvt.clientY - rect.top;
            const onMove = mv => {
                const nx = Math.max(8, Math.min(window.innerWidth - 180, mv.clientX - offX));
                const ny = Math.max(8, Math.min(window.innerHeight - 120, mv.clientY - offY));
                studioDrawer.style.left = `${nx}px`;
                studioDrawer.style.top = `${ny}px`;
                studioDrawer.style.right = 'auto';
            };
            const onUp = () => {
                window.removeEventListener('mousemove', onMove);
                window.removeEventListener('mouseup', onUp);
            };
            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', onUp);
        });
    }

    $('langSel').onchange = e => {
        studioState.lang = e.target.value;
        STORY.beats.forEach(b => { delete b.customText; });
        liveCue.triggered.clear();
        renderSubtitleLinesEditor();
        renderInShotTimeline();
        refreshNow();
    };
    if ($('subStyleGrid')) {
        $('subStyleGrid').addEventListener('click', e => {
            const card = e.target.closest('.sub-style-card');
            if (!card) return;
            const val = card.dataset.substyle;
            if (!val) return;
            studioState.subtitleStyle = val;
            $('subStyleGrid').querySelectorAll('.sub-style-card').forEach(b => b.classList.toggle('active', b === card));
            refreshNow();
        });
    }
    $('posYRange').oninput = e => {
        studioState.subtitleYPercent = +e.target.value;
        $('posValLbl').textContent = `${studioState.subtitleYPercent}%`;
        refreshNow();
    };
    $('fontSizeRange').oninput = e => {
        studioState.subtitleFontSize = +e.target.value;
        $('sizeValLbl').textContent = `${studioState.subtitleFontSize}px`;
        refreshNow();
    };
    $('bgPillChk').onchange = e => { studioState.subtitleBgPill = e.target.checked; refreshNow(); };
    $('subEnableChk').onchange = e => { studioState.subtitleEnabled = e.target.checked; refreshNow(); };
    $('downloadSrtDrawerBtn').onclick = downloadSRTFile;
    $('autoSyncBeatsBtn').onclick = () => {
        if (!STORY.beats.length) return;
        const totalDur = getTotalVideoDuration();
        const step = totalDur / STORY.beats.length;
        STORY.beats.forEach((b, i) => {
            b.start = roundTenth(i * step);
            b.end = Math.max(roundTenth(b.start + 0.3), roundTenth(Math.min(totalDur, (i + 1) * step)));
        });
        renderSubtitleLinesEditor();
        renderInShotTimeline();
        refreshNow();
    };

    $('addLineNowBtn').onclick = () => {
        const totalDur = getTotalVideoDuration();
        const startT = Math.min(totalDur - 0.5, roundTenth(elapsed));
        const endT = Math.min(totalDur, roundTenth(startT + 2.0));
        const newBeat = {
            uid: nextUid('b'),
            start: startT,
            end: Math.max(startT + 0.4, endT),
            hinglish: 'New subtitle line...',
            hindi: 'New subtitle line...',
            english: 'New subtitle line...',
            customText: 'New subtitle line...'
        };
        STORY.beats.push(newBeat);
        STORY.beats.sort((a, b) => a.start - b.start);
        renderSubtitleLinesEditor();
        renderInShotTimeline();
        refreshNow();
        const addedRow = subLinesList.querySelector(`[data-uid="${newBeat.uid}"]`);
        if (addedRow) addedRow.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    };

    $('muteBtn').onclick = e => {
        e.stopPropagation();
        isMuted = !isMuted;
        ensureAudio();
        updateLiveAudioGain();
        $('muteBtn').textContent = isMuted ? '🔇' : '🔊';
        if (isMuted) {
            // Audio muted via speakerGain
        }
    };

    const togglePause = () => {
        if (isEnded || isExporting) return;
        ensureAudio();
        isPaused = !isPaused;
        adCard.classList.toggle('is-paused', isPaused);
        $('pauseBtn').textContent = isPaused ? '▶' : '⏸';
        if (isPaused) {
            stopLoadedBufferPlayback();
        } else {
            resetPlayAnchor(elapsed);
            if (loadedAudioBuffer) playLoadedBufferFrom(elapsed);
        }
        notifyParent('PLAY_STATE', { isPaused, isEnded });
    };
    $('pauseBtn').onclick = e => { e.stopPropagation(); togglePause(); };
    previewCanvas.onclick = togglePause;

    $('timelineHit').onclick = e => {
        e.stopPropagation();
        if (isExporting) return;
        try { ensureAudio(); } catch (err) {}
        const totalDur = getTotalVideoDuration();
        const r = $('timelineHit').getBoundingClientRect();
        elapsed = snapToFrame(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * totalDur);
        resetPlayAnchor(elapsed);
        liveCue.triggered.clear();
        lastMusicPulseBucket = -1;
        if (loadedAudioBuffer && !isPaused) {
            try { playLoadedBufferFrom(elapsed); } catch (err) {}
        }
        const fmt = getCurrentFormat();
        try { renderCompositeFrame(previewCtx, fmt.pW, fmt.pH, elapsed, liveCue); } catch (err) {}
        updateHUD();
        updateInShotPlayheadUI();
        highlightCurrentSubtitleRow();
    };

    let lastExportMsg = '';

    function computeCurrentExportSig() {
        const sigSrc = JSON.stringify({
            ar: studioState.aspectRatio,
            st: studioState.subtitleStyle,
            lg: studioState.lang,
            mm: studioState.musicMood,
            clips: (STORY.clips || []).map(c => [c.sceneType, c.srcDuration, c.speed, c.overrideCharacter || '']),
            beats: (STORY.beats || []).map(b => [b.start, b.end, b.customText || b[studioState.lang] || ''])
        });
        let h = 2166136261;
        for (let i = 0; i < sigSrc.length; i++) {
            h ^= sigSrc.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        return (h >>> 0).toString(36);
    }

    async function consumeDownloadQuotaIfEmbedded(qKey) {
        if (!window.__STUDIO_EMBEDDED__) return true;
        const m = String(window.location.pathname || '').match(/^\/preview\/([a-zA-Z0-9_-]+)/);
        const runId = String(window.__STUDIO_RUN_ID__ || (m && m[1]) || STORY.id || '').trim();
        if (!runId) return true;
        try {
            const resp = await fetch('/api/quota/consume-download', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    run_id: runId,
                    quality: qKey || '1080p',
                    export_sig: computeCurrentExportSig()
                })
            });
            const raw = await resp.text();
            let data = {};
            try { data = JSON.parse(raw); } catch {}
            if (!resp.ok || !data.allowed) {
                notifyParent('EXPORT_ERROR', {
                    message: data.detail || `Download blocked (${resp.status}).`,
                    status: resp.status,
                    code: resp.status === 429 ? 'LIMIT_REACHED' : 'DOWNLOAD_ERROR'
                });
                return false;
            }
            if (data.quota) notifyParent('QUOTA_UPDATE', { quota: data.quota });
            return true;
        } catch (err) {
            notifyParent('EXPORT_ERROR', { message: `Download quota check failed: ${err.message || err}` });
            return false;
        }
    }

    async function handleDownloadQuality(q) {
        if (isExporting) return;
        setQuality(q || selectedQuality);
        const isCached = Boolean(cachedBlob && cachedQuality === selectedQuality);
        const blob = isCached ? cachedBlob : await exportStoryVideo(selectedQuality);
        if (!blob) return;
        notifyParent('EXPORT_PROGRESS', { pct: 99, text: 'Verifying download quota...' });
        const ok = await consumeDownloadQuotaIfEmbedded(selectedQuality);
        if (!ok) return;
        saveBlobToDisk(blob, selectedQuality);
        const mb = (blob.size / 1048576).toFixed(1);
        notifyParent('EXPORT_DONE', {
            ext: recordedExt,
            sizeMb: mb,
            message: (!isCached && lastExportMsg) ? lastExportMsg : '✓ Saved!'
        });
    }

    if ($('hudEditBtn')) {
        $('hudEditBtn').onclick = e => {
            e.stopPropagation();
            toggleSettingsPanel();
        };
    }

    function replayVideo() {
        if (isExporting) return;
        try { ensureAudio(); } catch (e) {}
        isEnded = isPaused = false;
        elapsed = 0;
        sandboxFrameInFlight = false;
        resetPlayAnchor(0);
        liveCue.triggered.clear();
        lastMusicPulseBucket = -1;
        adCard.classList.remove('is-ended', 'is-paused');
        $('pauseBtn').textContent = '⏸';
        const first = STORY.clips[0];
        if (USE_SANDBOX_RENDERER && first) {
            requestSandboxPreviewBitmap(first.sceneType, first.srcStart || 0, first.srcDuration || 4.0, first.zoom || 1.0, false, false);
        }
        const fmt = getCurrentFormat();
        try { renderCompositeFrame(previewCtx, fmt.pW, fmt.pH, 0, liveCue); } catch (e) {}
        updateHUD();
        if (loadedAudioBuffer) {
            try { playLoadedBufferFrom(0); } catch (e) {}
        }
        notifyParent('PLAY_STATE', { isPaused: false, isEnded: false });
    }
    $('replayBtn').onclick = replayVideo;
    $('endCloseBtn').onclick = e => {
        e.stopPropagation();
        isEnded = false;
        isPaused = true;
        adCard.classList.remove('is-ended');
        adCard.classList.add('is-paused');
        $('pauseBtn').textContent = '▶';
        notifyParent('PLAY_STATE', { isPaused: true, isEnded: false });
    };

    window.addEventListener('message', e => {
        const msg = e.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'EXPORT_MP4') {
            const qNorm = msg.quality === '4k' ? '4k' : (msg.quality === '720p' ? '720p' : '1080p');
            handleDownloadQuality(qNorm);
        } else if (msg.type === 'REPLAY') {
            replayVideo();
        } else if (msg.type === 'TOGGLE_PAUSE') {
            if (isEnded) replayVideo();
            else togglePause();
        } else if (msg.type === 'TOGGLE_EDITOR') {
            toggleSettingsPanel();
        } else if (msg.type === 'DOWNLOAD_SRT') {
            downloadSRTFile();
        } else if (msg.type === 'SET_ASPECT' && FORMAT_PRESETS[msg.aspectRatio]) {
            studioState.aspectRatio = msg.aspectRatio;
            applyAspectRatioUI();
            refreshNow();
        }
    });

    function updateHUD() {
        const totalDur = getTotalVideoDuration();
        const cl = Math.min(elapsed, totalDur);
        $('timerPill').textContent = `${formatClock(cl)} / ${formatClock(totalDur)}`;
        $('progressFill').style.width = `${(cl / totalDur) * 100}%`;
    }

    function animate(now) {
        if (!isAlive) return;
        const totalDur = getTotalVideoDuration();
        if (!isPaused && !isEnded && !isExporting) {
            const wallElapsed = playAnchorVideoSec + Math.max(0, (now - playAnchorWallMs) / 1000);
            elapsed = snapToFrame(Math.min(totalDur, wallElapsed));
            const fmt = getCurrentFormat();
            if (elapsed >= totalDur) {
                elapsed = totalDur;
                try { renderCompositeFrame(previewCtx, fmt.pW, fmt.pH, elapsed, liveCue); } catch (e) {}
                updateHUD();
                updateInShotPlayheadUI();
                isEnded = true;
                stopLoadedBufferPlayback();
                adCard.classList.add('is-ended');
                notifyParent('PLAY_STATE', { isPaused: false, isEnded: true });
            } else {
                try { renderCompositeFrame(previewCtx, fmt.pW, fmt.pH, elapsed, liveCue); } catch (e) {}
                updateHUD();
                if (studioDrawer.classList.contains('is-open')) {
                    updateInShotPlayheadUI();
                    if (studioState.activeTab === 'subtitles') highlightCurrentSubtitleRow();
                }
            }
        } else {
            resetPlayAnchor(elapsed);
        }
        requestAnimationFrame(animate);
    }

    syncAllDurationLabels();
    setQuality('1080p');
    syncSelectedClipInspector();
    renderInShotTimeline();
    renderSubtitleLinesEditor();
    // Always keep right-side Edit panel CLOSED by default until user clicks Edit
    toggleSettingsPanel(false);
    const initFmt = getCurrentFormat();
    try { renderCompositeFrame(previewCtx, initFmt.pW, initFmt.pH, 0, liveCue); } catch (e) {}
    if (window.__AUTO_AUDIO_URL__) {
        loadAudioFromUrl(window.__AUTO_AUDIO_URL__);
    } else if (STORY.id) {
        loadAudioFromIdb(STORY.id).then(cached => {
            if (cached && cached.bytes) {
                ensureAudio();
                audioCtx.decodeAudioData(cached.bytes.slice(0)).then(buf => {
                    loadedAudioBuffer = buf;
                    waveformPeaks = computeWaveformPeaks(buf, 260);
                    $('audioSourceStatus').textContent = `✓ Restored Audio: ${cached.name} (${buf.duration.toFixed(1)}s)`;
                    renderInShotTimeline();
                }).catch(() => {});
            }
        });
    }
    notifyParent('READY', { title: STORY.title, duration: getTotalVideoDuration(), aspectRatio: studioState.aspectRatio, selectedClipUid: studioState.selectedClipUid, elapsed });
    requestAnimationFrame(() => notifyEditorState());
    requestAnimationFrame(animate);
})();
