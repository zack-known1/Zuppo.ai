/**
 * StoryClone Studio Engine (9:16 Animated Story Player + InShot-Style 3-Column Editor + 1080p/4K MP4 Muxer)
 * Works both standalone inside the web dashboard and inside generated Tampermonkey .user.js scripts.
 */
(function () {
    'use strict';

    const DEFAULT_CHARACTERS = {
        charA: {
            id: 'charA',
            name: 'मोहन',
            skin: '#f2b880',
            skinShade: '#dc995d',
            hair: '#1a1412',
            top: '#f59e0b',
            topShade: '#d97706',
            hem: '#f8fafc',
            sandal: '#78350f',
            outline: '#14100c',
            bodyW: 16,
            headR: 21.5,
            elderly: false
        },
        charB: {
            id: 'charB',
            name: 'बूढ़ी अम्मा',
            skin: '#e5a978',
            skinShade: '#c98856',
            hair: '#e2e8f0',
            top: '#e57c58',
            topShade: '#cf6643',
            hem: '#9a3412',
            sandal: '#5c3317',
            outline: '#14100c',
            bodyW: 17.5,
            headR: 21,
            elderly: true
        }
    };

    const ENV_TEMPLATES = Object.freeze({
        villageNight:  { label: 'Night Village (Starry Sky)', color: '#1e3a8a', defaultDur: 10.0 },
        hutInterior:   { label: 'Warm Mud-Hut Interior',      color: '#b45309', defaultDur: 10.0 },
        stormyNight:   { label: 'Dark Emotional Night',       color: '#334155', defaultDur: 10.0 },
        sunsetPath:    { label: 'Golden Glow & Hope',         color: '#d97706', defaultDur: 10.0 },
        templeLamp:    { label: 'Fireflies & Blessing Glow',  color: '#ca8a04', defaultDur: 10.0 },
        sunriseMeadow: { label: 'Golden Sunrise & Finale',    color: '#ea580c', defaultDur: 10.0 },
        villageDay:    { label: 'Bright Morning Village',     color: '#15803d', defaultDur: 10.0 }
    });

    const QUALITY_PRESETS = Object.freeze({
        '1080p': { width: 1080, height: 1920, bitrate: 10_000_000, label: '1080p Full HD' },
        '4k':    { width: 2160, height: 3840, bitrate: 24_000_000, label: '4K Ultra HD' }
    });

    function mountStoryStudio(preloadedData, autoAudioUrl) {
        const HOST_ID = 'tm-nanha-deepak-zuppo-studio';
        const prevHost = document.getElementById(HOST_ID);
        if (prevHost) prevHost.remove();

        const incoming = preloadedData || window.__PRELOADED_STORY_DATA__ || {};
        const CHARACTERS = JSON.parse(JSON.stringify(incoming.characters || DEFAULT_CHARACTERS));
        if (!CHARACTERS.charA) CHARACTERS.charA = JSON.parse(JSON.stringify(DEFAULT_CHARACTERS.charA));
        if (!CHARACTERS.charB) CHARACTERS.charB = JSON.parse(JSON.stringify(DEFAULT_CHARACTERS.charB));

        const STORY = {
            id: incoming.id || 'clonedStory',
            title: incoming.title || 'नन्हा दीपक – उम्मीद की रोशनी 🪔',
            handle: incoming.handle || '@zuppo.ai4',
            fps: incoming.fps || 30,
            clips: JSON.parse(JSON.stringify(incoming.clips || [
                { uid: 'c_1', env: 'villageNight',  title: 'Scene 1: परिचय',   srcStart: 0, srcDuration: 10, speed: 1, zoom: 1, poseA: 'idle',       emotionA: 'happy',      poseB: 'lapHands',   emotionB: 'sad',   showProp: 'none' },
                { uid: 'c_2', env: 'hutInterior',   title: 'Scene 2: उम्मीद',   srcStart: 0, srcDuration: 10, speed: 1, zoom: 1, poseA: 'holdLamp',   emotionA: 'happy',      poseB: 'lapHands',   emotionB: 'sad',   showProp: 'lamp' },
                { uid: 'c_3', env: 'stormyNight',   title: 'Scene 3: संघर्ष',   srcStart: 0, srcDuration: 10, speed: 1, zoom: 1, poseA: 'holdLamp',   emotionA: 'happy',      poseB: 'lapHands',   emotionB: 'sad',   showProp: 'lamp' },
                { uid: 'c_4', env: 'sunsetPath',    title: 'Scene 4: मदद',     srcStart: 0, srcDuration: 10, speed: 1, zoom: 1, poseA: 'holdLamp',   emotionA: 'happy',      poseB: 'lapHands',   emotionB: 'happyTears', showProp: 'lamp' },
                { uid: 'c_5', env: 'templeLamp',    title: 'Scene 5: आशीर्वाद', srcStart: 0, srcDuration: 10, speed: 1, zoom: 1, poseA: 'holdLamp',   emotionA: 'happy',      poseB: 'blessHands', emotionB: 'happy', showProp: 'lamp' },
                { uid: 'c_6', env: 'sunriseMeadow', title: 'Scene 6: सीख',     srcStart: 0, srcDuration: 10, speed: 1, zoom: 1, poseA: 'holdLamp',   emotionA: 'happy',      poseB: 'blessHands', emotionB: 'happy', showProp: 'lamp' }
            ])),
            beats: JSON.parse(JSON.stringify((incoming.beats || []).map((b, i) => ({
                uid: b.uid || `b_${i + 1}`,
                start: Number(b.start || 0),
                end: Number(b.end || (Number(b.start || 0) + 3)),
                hindi: b.hindi || b.text || '',
                customText: b.customText
            })))),
            sfx: incoming.sfx || [
                { at: 0.4,  type: 'fluteBreath' },
                { at: 15.2, type: 'flameIgnite' },
                { at: 32.0, type: 'warmChime' },
                { at: 50.5, type: 'sunriseChord' }
            ]
        };

        if (!STORY.beats.length) {
            STORY.beats.push({ uid: 'b_1', start: 0.0, end: 5.0, hindi: 'कहानी की पहली पंक्ति...' });
        }

        const studioState = {
            activeTab: 'video',
            selectedClipUid: STORY.clips[0]?.uid || 'c_1',
            timelineZoomPx: 18,
            audioEnabled: true,
            musicEnabled: true,
            sfxEnabled: true,
            audioVolume: 100,
            audioOffset: 0.0,
            audioTrimStart: 0.0,
            subtitleStyle: 'devanagariClean',
            subtitleYPercent: 80.5,
            subtitleFontSize: 21,
            subtitleEnabled: true,
            hasUserDraggedPanel: false
        };

        let uidCounter = 500;
        const nextUid = prefix => `${prefix}_${++uidCounter}`;
        const roundTenth = v => Math.max(0, Math.round(v * 10) / 10);

        const getClipPlayDuration = clip => Math.max(0.25, clip.srcDuration / Math.max(0.25, clip.speed || 1.0));
        const getTotalVideoDuration = () => Math.max(0.5, Math.round(STORY.clips.reduce((acc, c) => acc + getClipPlayDuration(c), 0) * 100) / 100);
        const getSelectedClip = () => STORY.clips.find(c => c.uid === studioState.selectedClipUid) || STORY.clips[0];

        function getClipAtVideoTime(t) {
            let cursor = 0;
            for (let i = 0; i < STORY.clips.length; i++) {
                const c = STORY.clips[i];
                const pDur = getClipPlayDuration(c);
                if (t >= cursor && t < cursor + pDur) {
                    return { clip: c, index: i, clipStart: cursor, clipEnd: cursor + pDur, offsetInPlay: t - cursor };
                }
                cursor += pDur;
            }
            const last = STORY.clips[STORY.clips.length - 1];
            const lastDur = getClipPlayDuration(last);
            return { clip: last, index: STORY.clips.length - 1, clipStart: Math.max(0, cursor - lastDur), clipEnd: cursor, offsetInPlay: lastDur };
        }

        function formatClock(sec) {
            const s = Math.max(0, Math.floor(sec));
            return `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, '0')}`;
        }

        const getBeatText = beat => (beat.customText !== undefined ? beat.customText : beat.hindi);

        function generateSRTString() {
            const toSrtTime = sec => {
                const clamped = Math.max(0, sec);
                const h = Math.floor(clamped / 3600).toString().padStart(2, '0');
                const m = Math.floor((clamped % 3600) / 60).toString().padStart(2, '0');
                const s = Math.floor(clamped % 60).toString().padStart(2, '0');
                const ms = Math.round((clamped - Math.floor(clamped)) * 1000).toString().padStart(3, '0');
                return `${h}:${m}:${s},${ms}`;
            };
            return STORY.beats.map((b, i) => `${i + 1}\n${toSrtTime(b.start)} --> ${toSrtTime(b.end)}\n${getBeatText(b)}\n`).join('\n');
        }

        // Shadow DOM Host
        const host = document.createElement('div');
        host.id = HOST_ID;
        document.body.appendChild(host);
        const shadow = host.attachShadow({ mode: 'open' });

        const envOptionsHTML = Object.entries(ENV_TEMPLATES)
            .map(([k, v]) => `<option value="${k}">${v.label}</option>`)
            .join('');

        shadow.innerHTML = `
            <style>
                * { box-sizing: border-box; font-family: "Noto Sans Devanagari", "Nirmala UI", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
                .ad-backdrop { position: fixed; inset: 0; background: rgba(6, 9, 15, 0.88); backdrop-filter: blur(8px); display: flex; align-items: center; justify-content: center; padding: 16px; z-index: 2147483646; transition: padding 0.2s ease; }
                @media (min-width: 920px) {
                    .ad-backdrop.panel-docked-right { justify-content: flex-start; padding-left: max(24px, calc(50vw - 455px)); }
                }
                .ad-card { position: relative; width: min(364px, 92vw); aspect-ratio: 9 / 16; max-height: 88vh; background: #090d1a; border: 1px solid rgba(255,255,255,0.22); border-radius: 20px; overflow: hidden; box-shadow: 0 28px 70px rgba(0,0,0,0.92); color: #f8fafc; user-select: none; flex-shrink: 0; }
                .ad-card.drag-over { outline: 3px dashed #f59e0b; outline-offset: -6px; }
                canvas#previewCanvas { width: 100%; height: 100%; display: block; cursor: pointer; }
                .hover-hud { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: space-between; opacity: 0; pointer-events: none; transition: opacity 0.2s ease; z-index: 4; }
                .ad-card:hover .hover-hud, .ad-card.is-paused .hover-hud, .ad-card.settings-open .hover-hud { opacity: 1; }
                .ad-card.is-ended .hover-hud { opacity: 0 !important; pointer-events: none !important; }
                .hud-top { background: linear-gradient(180deg, rgba(9,13,22,0.92) 0%, rgba(9,13,22,0) 100%); padding: 12px 10px 26px; display: flex; align-items: center; justify-content: space-between; gap: 4px; }
                .badge-top { background: rgba(15,23,42,0.92); border: 1px solid rgba(255,255,255,0.2); color: #fbbf24; font-size: 9.5px; font-weight: 800; padding: 5px 7px; border-radius: 7px; white-space: nowrap; }
                .live-spd-chip { background: rgba(15,23,42,0.92); border: 1px solid rgba(56,189,248,0.45); color: #38bdf8; font-size: 9.5px; font-weight: 800; padding: 4px 6px; border-radius: 6px; }
                .live-spd-chip.fast { color: #fb7185; border-color: #fb7185; }
                .live-spd-chip.slow { color: #38bdf8; border-color: #38bdf8; }
                .top-actions { display: flex; align-items: center; gap: 4px; pointer-events: auto; }
                .ctrl-btn { background: rgba(15,23,42,0.92); border: 1px solid rgba(255,255,255,0.22); color: #f8fafc; font-size: 10px; font-weight: 700; padding: 5px 6px; border-radius: 7px; cursor: pointer; white-space: nowrap; }
                .ctrl-btn:hover { background: rgba(30,41,59,0.98); }
                .ctrl-btn.audio-tag { color: #facc15; border-color: rgba(250,204,21,0.5); }
                .ctrl-btn.audio-tag.loaded { color: #4ade80; border-color: rgba(74,222,128,0.6); }
                .ctrl-btn.hd-tag { color: #38bdf8; border-color: rgba(56,189,248,0.5); }
                .ctrl-btn.studio-tag { color: #4ade80; border-color: rgba(74,222,128,0.45); }
                .hud-bottom { background: linear-gradient(0deg, rgba(9,13,22,0.94) 0%, rgba(9,13,22,0.6) 65%, rgba(9,13,22,0) 100%); padding: 28px 14px 12px; display: flex; flex-direction: column; gap: 7px; pointer-events: auto; }
                .meta-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
                .ad-title { font-size: 12px; font-weight: 700; color: #f8fafc; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
                .timer-pill { flex-shrink: 0; font-size: 11px; font-weight: 700; color: #cbd5e1; font-variant-numeric: tabular-nums; }
                .timeline-hit { width: 100%; padding: 5px 0; cursor: pointer; }
                .progress-track { width: 100%; height: 4px; background: rgba(255,255,255,0.25); border-radius: 99px; overflow: hidden; }
                .timeline-hit:hover .progress-track { height: 7px; }
                .progress-fill { height: 100%; width: 0%; background: linear-gradient(90deg, #f59e0b, #fef08a); border-radius: 99px; }
                .center-status { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); background: rgba(15,23,42,0.88); border: 1px solid rgba(255,255,255,0.25); color: #fff; font-size: 14px; font-weight: 800; padding: 10px 18px; border-radius: 99px; opacity: 0; pointer-events: none; z-index: 3; }
                .ad-card.is-paused:not(.is-ended) .center-status { opacity: 1; }

                .studio-drawer { position: fixed; top: 34px; right: 20px; width: min(500px, 95vw); max-height: 90vh; background: #0c101d; border: 1px solid rgba(251,191,36,0.45); border-radius: 16px; box-shadow: 0 24px 64px rgba(0,0,0,0.92); display: none; flex-direction: column; overflow: hidden; z-index: 2147483647; color: #f8fafc; }
                .studio-drawer.is-open { display: flex; }
                .drawer-hdr { display: flex; align-items: center; justify-content: space-between; font-size: 12px; font-weight: 800; color: #fbbf24; background: #13192b; border-bottom: 1px solid rgba(255,255,255,0.14); padding: 9px 12px; cursor: grab; user-select: none; }
                .drawer-hdr:active { cursor: grabbing; }
                .hdr-meta { font-size: 10px; color: #4ade80; background: rgba(74,222,128,0.14); border: 1px solid rgba(74,222,128,0.35); padding: 2px 7px; border-radius: 99px; margin-left: 6px; }
                .drawer-close { background: rgba(30,41,59,0.9); border: 1px solid rgba(255,255,255,0.18); color: #cbd5e1; width: 24px; height: 24px; border-radius: 6px; font-size: 12px; cursor: pointer; }
                .drawer-close:hover { background: #ef4444; color: #fff; }

                .col-tabs { display: grid; grid-template-columns: 1fr 1fr 1fr; background: #070a12; border-bottom: 1px solid rgba(255,255,255,0.14); padding: 5px; gap: 5px; }
                .tab-btn { background: transparent; border: 1px solid transparent; color: #94a3b8; font-size: 11px; font-weight: 800; padding: 7px 6px; border-radius: 8px; cursor: pointer; }
                .tab-btn.active { background: #1e293b; border-color: #fbbf24; color: #fbbf24; }

                .tab-pane { display: none; padding: 10px 12px; flex-direction: column; gap: 9px; overflow-y: auto; max-height: calc(90vh - 84px); }
                .tab-pane.active { display: flex; }

                .inshot-box { background: #070a12; border: 1px solid rgba(255,255,255,0.16); border-radius: 11px; padding: 8px; display: flex; flex-direction: column; gap: 6px; }
                .inshot-top-bar { display: flex; align-items: center; justify-content: space-between; font-size: 10px; font-weight: 800; color: #cbd5e1; }
                .inshot-time-readout { font-family: monospace; font-size: 11px; color: #facc15; background: #13192b; padding: 2px 7px; border-radius: 5px; border: 1px solid rgba(250,204,21,0.35); }
                .inshot-scroll { position: relative; width: 100%; overflow-x: auto; overflow-y: hidden; background: #0b0f1a; border: 1px solid rgba(255,255,255,0.12); border-radius: 8px; padding-bottom: 6px; cursor: pointer; }
                .inshot-canvas-tracks { position: relative; min-width: 100%; height: 146px; }
                .inshot-ruler { position: relative; height: 20px; background: #13192b; border-bottom: 1px solid rgba(255,255,255,0.12); }
                .ruler-tick { position: absolute; top: 0; bottom: 0; border-left: 1px solid rgba(148,163,184,0.4); font-size: 8.5px; color: #94a3b8; padding-left: 3px; line-height: 18px; pointer-events: none; }
                .track-video { position: relative; height: 52px; margin-top: 5px; }
                .v-clip-block { position: absolute; top: 0; height: 50px; border-radius: 7px; border: 2px solid rgba(255,255,255,0.22); overflow: hidden; display: flex; flex-direction: column; justify-content: space-between; padding: 4px 12px; cursor: pointer; }
                .v-clip-block.selected { border-color: #ffffff; box-shadow: 0 0 0 2px #facc15; z-index: 3; }
                .v-clip-title { font-size: 9.5px; font-weight: 800; color: #ffffff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
                .v-clip-badges { display: flex; align-items: center; justify-content: space-between; gap: 3px; }
                .spd-tag { font-size: 8.5px; font-weight: 900; padding: 1px 4px; border-radius: 4px; background: rgba(9,13,22,0.82); color: #e2e8f0; }
                .spd-tag.fast { background: #dc2626; color: #fff; }
                .spd-tag.slow { background: #0284c7; color: #fff; }
                .dur-tag { font-size: 8.5px; font-weight: 700; color: rgba(255,255,255,0.92); }
                .trim-handle { position: absolute; top: 0; bottom: 0; width: 10px; background: #fff; color: #090d16; display: none; align-items: center; justify-content: center; font-size: 8px; font-weight: 900; cursor: ew-resize; z-index: 4; }
                .v-clip-block.selected .trim-handle { display: flex; }
                .trim-handle.left { left: 0; border-radius: 4px 0 0 4px; }
                .trim-handle.right { right: 0; border-radius: 0 4px 4px 0; }
                .track-audio { position: relative; height: 30px; margin-top: 5px; background: rgba(30,41,59,0.55); border-radius: 5px; overflow: hidden; }
                canvas#waveCanvas { width: 100%; height: 100%; display: block; pointer-events: none; }
                .track-subs { position: relative; height: 22px; margin-top: 4px; }
                .sub-pill-block { position: absolute; top: 0; height: 20px; background: rgba(234,179,8,0.28); border: 1px solid #facc15; color: #fef08a; font-size: 8.5px; font-weight: 700; padding: 0 5px; line-height: 18px; border-radius: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
                .inshot-playhead { position: absolute; top: 0; bottom: 0; width: 2px; background: #fff; box-shadow: 0 0 6px rgba(255,255,255,0.9); pointer-events: none; z-index: 6; }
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
                .spd-pill.active { background: #2563eb; border-color: #60a5fa; color: #fff; }
                .btn-row { display: flex; gap: 6px; flex-wrap: wrap; }
                .mini-btn { flex: 1; background: #2563eb; border: none; color: #fff; font-size: 10.5px; font-weight: 800; padding: 7px 8px; border-radius: 7px; cursor: pointer; white-space: nowrap; }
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
                .end-screen { position: absolute; inset: 0; background: rgba(9,13,22,0.92); backdrop-filter: blur(8px); display: none; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 22px; gap: 9px; z-index: 6; }
                .ad-card.is-ended .end-screen { display: flex; }
                .close-x { position: absolute; top: 14px; right: 14px; background: rgba(30,41,59,0.9); border: 1px solid rgba(255,255,255,0.22); color: #cbd5e1; width: 30px; height: 30px; border-radius: 50%; font-size: 14px; cursor: pointer; }
                .close-x:hover { background: #ef4444; color: #fff; }
                .end-badge { background: rgba(34,197,94,0.18); border: 1px solid rgba(34,197,94,0.45); color: #4ade80; font-size: 11px; font-weight: 700; padding: 4px 10px; border-radius: 99px; }
                .end-title { font-size: 15px; font-weight: 800; color: #f8fafc; }
                .end-sub { font-size: 11px; color: #cbd5e1; }
                .quality-switch { display: flex; gap: 8px; width: 100%; max-width: 250px; background: rgba(15,23,42,0.92); padding: 4px; border-radius: 10px; border: 1px solid rgba(255,255,255,0.15); }
                .q-pill { flex: 1; background: transparent; border: none; color: #94a3b8; font-size: 11.5px; font-weight: 800; padding: 7px 6px; border-radius: 7px; cursor: pointer; }
                .q-pill.active { background: #2563eb; color: #fff; }
                .download-btn { width: 100%; max-width: 250px; background: linear-gradient(135deg, #f59e0b, #ea580c); border: none; color: #fff; font-size: 13px; font-weight: 800; padding: 11px 16px; border-radius: 12px; cursor: pointer; }
                .download-btn:disabled { opacity: 0.78; cursor: wait; }
                .srt-btn { width: 100%; max-width: 250px; background: #15803d; border: none; color: #fff; font-size: 12px; font-weight: 800; padding: 9px 14px; border-radius: 10px; cursor: pointer; }
                .replay-btn { width: 100%; max-width: 250px; background: rgba(30,41,59,0.9); border: 1px solid rgba(255,255,255,0.22); color: #e2e8f0; font-size: 12px; font-weight: 700; padding: 8px 16px; border-radius: 12px; cursor: pointer; }
                .validation-note { font-size: 10px; color: #38bdf8; min-height: 14px; }
                .card-close-btn { position: absolute; top: 10px; right: 10px; z-index: 8; }
            </style>
            <div class="ad-backdrop" id="adBackdrop">
                <div class="ad-card" id="adCard">
                    <canvas id="previewCanvas"></canvas>
                    <input type="file" id="audioFileInput" accept="audio/*,video/*" style="display:none" />
                    <div class="center-status">⏸ Paused</div>
                    <div class="hover-hud">
                        <div class="hud-top">
                            <div style="display:flex; align-items:center; gap:4px;">
                                <span class="badge-top" id="topBadgePill">${STORY.handle}</span>
                                <span class="live-spd-chip" id="liveClipSpdBadge">1.0x</span>
                            </div>
                            <div class="top-actions">
                                <button class="ctrl-btn audio-tag" id="loadAudioHudBtn" title="Load voiceover audio">📂 Voice</button>
                                <button class="ctrl-btn studio-tag" id="studioToggleBtn">✂ Edit</button>
                                <button class="ctrl-btn hd-tag" id="hudQualityBtn">1080p</button>
                                <button class="ctrl-btn" id="pauseBtn">⏸</button>
                                <button class="ctrl-btn" id="muteBtn">🔊</button>
                                <button class="ctrl-btn" id="hudCloseBtn" title="Exit Studio">✕</button>
                            </div>
                        </div>
                        <div class="hud-bottom">
                            <div class="meta-row">
                                <div class="ad-title" id="hudTitle">${STORY.title}</div>
                                <span class="timer-pill" id="timerPill">0:00 / 1:00</span>
                            </div>
                            <div class="timeline-hit" id="timelineHit">
                                <div class="progress-track"><div class="progress-fill" id="progressFill"></div></div>
                            </div>
                        </div>
                    </div>
                    <div class="end-screen">
                        <button class="close-x" id="closeBtn">✕</button>
                        <span class="end-badge" id="endBadgeText">✓ Story Complete • ${STORY.handle}</span>
                        <div class="end-title">${STORY.title}</div>
                        <div class="end-sub" id="endResInfo">1080×1920 (Standard MP4)</div>
                        <div class="quality-switch">
                            <button class="q-pill active" id="q1080Btn">1080p Full HD</button>
                            <button class="q-pill" id="q4kBtn">4K Ultra HD</button>
                        </div>
                        <button class="download-btn" id="downloadBtn">⬇ Export & Download 1080p MP4</button>
                        <button class="srt-btn" id="downloadSrtEndBtn">⬇ Download .SRT File</button>
                        <button class="replay-btn" id="replayBtn">↻ Watch Again</button>
                        <div class="validation-note" id="validationNote"></div>
                    </div>
                </div>

                <div class="studio-drawer" id="studioDrawer">
                    <div class="drawer-hdr" id="drawerDragHeader">
                        <div>
                            <span>✥ InShot StoryClone Studio</span>
                            <span class="hdr-meta" id="hdrDurationPill">Total: 60.0s</span>
                        </div>
                        <button class="drawer-close" id="drawerCloseBtn">✕</button>
                    </div>
                    <div class="col-tabs">
                        <button class="tab-btn active" data-tab="video">🎬 Video Edit</button>
                        <button class="tab-btn" data-tab="audio">🔊 Audio</button>
                        <button class="tab-btn" data-tab="subtitles">💬 Subtitles</button>
                    </div>
                    <div class="tab-pane active" id="pane_video">
                        <div class="inshot-box">
                            <div class="inshot-top-bar">
                                <span>Multi-Track Timeline (Tap to Scrub / Select Clip)</span>
                                <span class="inshot-time-readout" id="inshotPlayheadTime">00:00.0</span>
                            </div>
                            <div class="inshot-scroll" id="inshotScroll">
                                <div class="inshot-canvas-tracks" id="inshotTracksInner">
                                    <div class="inshot-ruler" id="inshotRuler"></div>
                                    <div class="track-video" id="inshotVideoTrack"></div>
                                    <div class="track-audio" id="inshotAudioTrack"><canvas id="waveCanvas"></canvas></div>
                                    <div class="track-subs" id="inshotSubsTrack"></div>
                                    <div class="inshot-playhead" id="inshotPlayhead" style="left:0px;"></div>
                                </div>
                            </div>
                        </div>
                        <div class="inshot-toolbar">
                            <button class="tool-tile" id="toolSplitBtn"><span class="tool-icon">✂</span><span>Split</span></button>
                            <button class="tool-tile" id="toolDupBtn"><span class="tool-icon">📋</span><span>Duplicate</span></button>
                            <button class="tool-tile" id="toolMoveLeftBtn"><span class="tool-icon">⬅</span><span>Move L</span></button>
                            <button class="tool-tile" id="toolMoveRightBtn"><span class="tool-icon">➡</span><span>Move R</span></button>
                            <button class="tool-tile danger" id="toolDeleteBtn"><span class="tool-icon">🗑</span><span>Delete</span></button>
                        </div>
                        <div class="section-card">
                            <div class="card-title">
                                <span id="selClipHeaderLbl">Selected Clip Speed</span>
                                <span id="selClipSpdVal" style="color:#38bdf8;">1.00x</span>
                            </div>
                            <div class="field"><input type="range" id="clipSpeedRange" min="0.5" max="2.0" step="0.05" value="1.0" /></div>
                            <div class="pill-bar" id="clipSpeedPresets">
                                <button class="spd-pill" data-spd="0.5">0.5x</button>
                                <button class="spd-pill" data-spd="0.75">0.75x</button>
                                <button class="spd-pill active" data-spd="1.0">1.0x</button>
                                <button class="spd-pill" data-spd="1.25">1.25x</button>
                                <button class="spd-pill" data-spd="1.5">1.5x</button>
                                <button class="spd-pill" data-spd="2.0">2.0x</button>
                            </div>
                            <div class="ctrl-grid">
                                <div class="field">
                                    <label>Scene Environment</label>
                                    <select id="clipEnvSel">${envOptionsHTML}</select>
                                </div>
                                <div class="field">
                                    <label>Prop</label>
                                    <select id="clipPropSel">
                                        <option value="lamp">Glowing Diya / Lamp</option>
                                        <option value="none">No Prop</option>
                                    </select>
                                </div>
                            </div>
                            <div class="btn-row">
                                <button class="mini-btn" id="applySpeedAllBtn">Apply Speed to All</button>
                                <button class="mini-btn warn" id="exportNowStudioBtn">⬇ Export MP4</button>
                            </div>
                        </div>
                        <div class="section-card">
                            <div class="card-title"><span>➕ Add Scene Part</span></div>
                            <div class="ctrl-grid">
                                <div class="field"><select id="addSceneTypeSel">${envOptionsHTML}</select></div>
                                <button class="mini-btn sec" id="addClipBtn">+ Insert Scene</button>
                            </div>
                        </div>
                    </div>

                    <div class="tab-pane" id="pane_audio">
                        <div class="section-card">
                            <div class="card-title"><span>🎵 Voiceover & Flute/Piano Music</span></div>
                            <div style="font-size:10.5px; color:#fde047; font-weight:700;" id="audioSourceStatus">
                                Active: Soft Flute & Piano Music + Built-in TTS
                            </div>
                            <div class="btn-row">
                                <button class="mini-btn warn" id="loadAudioTabBtn">📂 Load Audio File</button>
                                <button class="mini-btn danger" id="clearAudioBtn" style="flex:0 0 auto;">✕ Reset</button>
                            </div>
                        </div>
                        <div class="section-card">
                            <div class="card-title"><span>🎚 Volume, Sync & Trim</span></div>
                            <div class="field">
                                <label>Audio Volume <span id="volValLbl">100%</span></label>
                                <input type="range" id="audioVolRange" min="0" max="200" step="5" value="100" />
                            </div>
                            <div class="field">
                                <label>Voice Sync <span id="audOffsetLbl">0.0s</span></label>
                                <div class="btn-row">
                                    <button class="sm-btn" id="audOffsetMinus">-0.2s</button>
                                    <input type="range" id="audOffsetRange" min="-5.0" max="5.0" step="0.1" value="0.0" style="flex:1;" />
                                    <button class="sm-btn" id="audOffsetPlus">+0.2s</button>
                                </div>
                            </div>
                            <div class="field">
                                <label>Trim Intro <span id="audTrimLbl">0.0s</span></label>
                                <input type="range" id="audTrimRange" min="0" max="15" step="0.1" value="0.0" />
                            </div>
                            <div class="toggle-row">
                                <label class="chk-label"><input type="checkbox" id="audioEnableChk" checked /> Audio ON</label>
                                <label class="chk-label"><input type="checkbox" id="musicEnableChk" checked /> Flute & Piano</label>
                                <label class="chk-label"><input type="checkbox" id="sfxEnableChk" checked /> SFX</label>
                            </div>
                        </div>
                    </div>

                    <div class="tab-pane" id="pane_subtitles">
                        <div class="section-card">
                            <div class="ctrl-grid">
                                <div class="field">
                                    <label>Subtitle Style</label>
                                    <select id="styleSel">
                                        <option value="devanagariClean" selected>1. White + Outline</option>
                                        <option value="karaoke">2. Karaoke Golden</option>
                                        <option value="darkPill">3. Dark Pill</option>
                                    </select>
                                </div>
                                <div class="field">
                                    <label>Font Size <span id="sizeValLbl">21px</span></label>
                                    <input type="range" id="fontSizeRange" min="15" max="28" value="21" />
                                </div>
                                <div class="field full">
                                    <label>Position <span id="posValLbl">80.5%</span></label>
                                    <input type="range" id="posYRange" min="15" max="88" step="0.5" value="80.5" />
                                </div>
                            </div>
                            <div class="btn-row">
                                <button class="mini-btn" id="addLineNowBtn">+ Add Line at Playhead</button>
                                <button class="mini-btn sec" id="downloadSrtDrawerBtn">⬇ Download .SRT</button>
                            </div>
                            <div class="toggle-row">
                                <label class="chk-label"><input type="checkbox" id="subEnableChk" checked /> Subtitles ON</label>
                            </div>
                        </div>
                        <div class="card-title">
                            <span>Per-Line Timing & Text Editor</span>
                            <span id="lineCountBadge">0 Lines</span>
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
        const PREVIEW_W = 720, PREVIEW_H = 1280;
        previewCanvas.width = PREVIEW_W;
        previewCanvas.height = PREVIEW_H;

        const exportCanvas = document.createElement('canvas');
        const exportCtx = exportCanvas.getContext('2d', { alpha: false });

        // Audio Engine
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
            if (speakerGain) speakerGain.gain.value = isMuted ? 0 : (studioState.audioVolume / 100);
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

        function computeWaveformPeaks(audioBuf, buckets = 280) {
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

        async function loadAudioBytes(arrayBuffer, labelName) {
            ensureAudio();
            loadedAudioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
            waveformPeaks = computeWaveformPeaks(loadedAudioBuffer, 280);
            $('loadAudioHudBtn').textContent = '✓ Voice';
            $('loadAudioHudBtn').classList.add('loaded');
            $('audioSourceStatus').textContent = `✓ Loaded: ${labelName} (${loadedAudioBuffer.duration.toFixed(1)}s)`;
            cachedBlob = cachedQuality = null;
            updateDownloadLabel();
            renderInShotTimeline();
            if ('speechSynthesis' in window) window.speechSynthesis.cancel();
            if (!isPaused && !isEnded) playLoadedBufferFrom(elapsed);
        }

        async function loadAudioOrVideoFile(file) {
            if (!file) return;
            $('loadAudioHudBtn').textContent = '⏳ Decoding...';
            try {
                await loadAudioBytes(await file.arrayBuffer(), file.name);
            } catch (err) {
                $('loadAudioHudBtn').textContent = '📂 Voice';
                $('audioSourceStatus').textContent = `Error: ${err.message}`;
            }
        }

        function scheduleFluteAndPianoNote(ctx, destNode, stepIdx, startTime) {
            const fluteNotes = [293.66, 329.63, 369.99, 440.00, 493.88, 440.00, 369.99, 329.63];
            const pianoNotes = [146.83, 220.00, 293.66, 185.00, 246.94, 220.00, 164.81, 146.83];
            const pOsc = ctx.createOscillator(), pGain = ctx.createGain();
            pOsc.type = 'sine';
            pOsc.frequency.setValueAtTime(pianoNotes[stepIdx % pianoNotes.length], startTime);
            pGain.gain.setValueAtTime(0.001, startTime);
            pGain.gain.linearRampToValueAtTime(0.022, startTime + 0.04);
            pGain.gain.exponentialRampToValueAtTime(0.0008, startTime + 0.85);
            pOsc.connect(pGain); pGain.connect(destNode);
            pOsc.start(startTime); pOsc.stop(startTime + 0.88);
            if (stepIdx % 2 === 0) {
                const fOsc = ctx.createOscillator(), fGain = ctx.createGain();
                const freq = fluteNotes[(stepIdx / 2) % fluteNotes.length];
                fOsc.type = 'triangle';
                fOsc.frequency.setValueAtTime(freq * 0.99, startTime);
                fOsc.frequency.linearRampToValueAtTime(freq, startTime + 0.25);
                fGain.gain.setValueAtTime(0.001, startTime);
                fGain.gain.linearRampToValueAtTime(0.026, startTime + 0.28);
                fGain.gain.exponentialRampToValueAtTime(0.0008, startTime + 1.45);
                fOsc.connect(fGain); fGain.connect(destNode);
                fOsc.start(startTime); fOsc.stop(startTime + 1.50);
            }
        }

        function scheduleAmbientTone(ctx, destNode, type, startTime) {
            const osc = ctx.createOscillator(), gain = ctx.createGain();
            osc.connect(gain); gain.connect(destNode);
            if (type === 'voice') {
                osc.type = 'sine'; osc.frequency.setValueAtTime(175, startTime);
                gain.gain.setValueAtTime(0.04, startTime); gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.085);
                osc.start(startTime); osc.stop(startTime + 0.09);
            } else {
                osc.type = 'sine'; osc.frequency.setValueAtTime(440, startTime);
                osc.frequency.exponentialRampToValueAtTime(659.25, startTime + 0.45);
                gain.gain.setValueAtTime(0.06, startTime); gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.5);
                osc.start(startTime); osc.stop(startTime + 0.52);
            }
        }

        function triggerLiveAudioCues(videoT, cueState) {
            if (!studioState.audioEnabled || !cueState) return;
            if (studioState.musicEnabled) {
                const stepIdx = Math.floor(videoT / 0.8);
                const mKey = `bgm_${stepIdx}`;
                if (!cueState.triggered.has(mKey)) {
                    cueState.triggered.add(mKey);
                    ensureAudio();
                    if (speakerGain) scheduleFluteAndPianoNote(audioCtx, speakerGain, stepIdx, audioCtx.currentTime);
                }
            }
            const activeBeat = STORY.beats.find(b => videoT >= b.start && videoT <= b.end) || null;
            if (activeBeat && !loadedAudioBuffer) {
                const segKey = `seg_${activeBeat.uid}`;
                if (!cueState.triggered.has(segKey)) {
                    cueState.triggered.add(segKey);
                    if (!isMuted && 'speechSynthesis' in window) {
                        try {
                            window.speechSynthesis.cancel();
                            const u = new SpeechSynthesisUtterance(getBeatText(activeBeat));
                            u.lang = 'hi-IN'; u.rate = 0.94;
                            window.speechSynthesis.speak(u);
                        } catch (e) {}
                    }
                }
            }
        }

        async function renderFullOfflineAudioBuffer(sampleRate = 44100) {
            const totalDur = getTotalVideoDuration();
            const offlineCtx = new OfflineAudioContext(2, Math.ceil(totalDur * sampleRate), sampleRate);
            if (!studioState.audioEnabled) return await offlineCtx.startRendering();
            const masterGain = offlineCtx.createGain();
            masterGain.gain.value = studioState.audioVolume / 100;
            masterGain.connect(offlineCtx.destination);
            if (studioState.musicEnabled) {
                const totalSteps = Math.floor(totalDur / 0.8);
                for (let s = 0; s < totalSteps; s++) scheduleFluteAndPianoNote(offlineCtx, masterGain, s, s * 0.8);
            }
            if (loadedAudioBuffer) {
                const src = offlineCtx.createBufferSource();
                src.buffer = loadedAudioBuffer; src.connect(masterGain);
                if (studioState.audioOffset >= 0) src.start(studioState.audioOffset, studioState.audioTrimStart);
                else {
                    const skip = studioState.audioTrimStart + Math.abs(studioState.audioOffset);
                    if (skip < loadedAudioBuffer.duration) src.start(0, skip);
                }
            }
            return await offlineCtx.startRendering();
        }

        // Visual Primitives (3D-Shaded Indian Village + Characters + Props)
        const lerp = (a, b, f) => a + (b - a) * f;
        const smoothstep = (e0, e1, x) => {
            const u = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
            return u * u * (3 - 2 * u);
        };

        function drawBrandTag(ctx) {
            ctx.save();
            ctx.fillStyle = 'rgba(255, 255, 255, 0.56)';
            ctx.font = '700 10px "Segoe UI", sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(STORY.handle, 180, 622);
            ctx.restore();
        }

        function drawGlowingDiya(ctx, x, y, scale = 1.0, lit = true, t = 0) {
            ctx.save(); ctx.translate(x, y); ctx.scale(scale, scale);
            if (lit) {
                const pulse = 0.92 + Math.sin(t * 14 + x) * 0.08;
                const halo = ctx.createRadialGradient(0, -14, 2, 0, -14, 52 * pulse);
                halo.addColorStop(0, 'rgba(254, 249, 195, 0.95)');
                halo.addColorStop(0.35, 'rgba(251, 191, 36, 0.45)');
                halo.addColorStop(1, 'rgba(251, 191, 36, 0)');
                ctx.fillStyle = halo;
                ctx.beginPath(); ctx.arc(0, -14, 52 * pulse, 0, Math.PI * 2); ctx.fill();
            }
            ctx.fillStyle = '#b45309'; ctx.strokeStyle = '#14100c'; ctx.lineWidth = 2;
            ctx.beginPath(); ctx.moveTo(-14, -4); ctx.quadraticCurveTo(0, 8, 14, -4);
            ctx.lineTo(10, 5); ctx.quadraticCurveTo(0, 11, -10, 5); ctx.closePath();
            ctx.fill(); ctx.stroke();
            ctx.fillStyle = '#f59e0b';
            ctx.beginPath(); ctx.ellipse(0, -4, 11, 3, 0, 0, Math.PI * 2); ctx.fill();
            if (lit) {
                const sway = Math.sin(t * 22 + x) * 2.2;
                ctx.fillStyle = '#f97316';
                ctx.beginPath(); ctx.moveTo(0, -4); ctx.quadraticCurveTo(-8, -14, sway, -28); ctx.quadraticCurveTo(8, -14, 0, -4); ctx.fill();
                ctx.fillStyle = '#fef9c3';
                ctx.beginPath(); ctx.moveTo(0, -5); ctx.quadraticCurveTo(-4, -12, sway * 0.6, -21); ctx.quadraticCurveTo(4, -12, 0, -5); ctx.fill();
            }
            ctx.restore();
        }

        function drawVillageHut(ctx, x, groundY, scale = 1.0, windowGlow = 0) {
            ctx.save(); ctx.translate(x, groundY); ctx.scale(scale, scale);
            ctx.strokeStyle = '#14100c'; ctx.lineWidth = 2.2;
            ctx.fillStyle = 'rgba(9, 13, 22, 0.42)';
            ctx.beginPath(); ctx.ellipse(0, 3, 62, 11, 0, 0, Math.PI * 2); ctx.fill();
            const wallG = ctx.createLinearGradient(-46, -68, 46, 0);
            wallG.addColorStop(0, '#a16236'); wallG.addColorStop(1, '#6b3e1e');
            ctx.fillStyle = wallG; ctx.fillRect(-46, -68, 92, 68); ctx.strokeRect(-46, -68, 92, 68);
            ctx.fillStyle = '#3b200d'; ctx.fillRect(-12, -46, 24, 46); ctx.strokeRect(-12, -46, 24, 46);
            ctx.fillStyle = windowGlow > 0.1 ? `rgba(254, 240, 138, ${windowGlow})` : '#1e293b';
            ctx.fillRect(20, -44, 16, 16); ctx.strokeRect(20, -44, 16, 16);
            const roofG = ctx.createLinearGradient(0, -108, 0, -64);
            roofG.addColorStop(0, '#ca8a04'); roofG.addColorStop(1, '#78350f');
            ctx.fillStyle = roofG;
            ctx.beginPath(); ctx.moveTo(-58, -64); ctx.lineTo(0, -108); ctx.lineTo(58, -64); ctx.closePath();
            ctx.fill(); ctx.stroke();
            ctx.restore();
        }

        function drawVillageTree(ctx, x, groundY, scale = 1.0, nightTint = true) {
            ctx.save(); ctx.translate(x, groundY); ctx.scale(scale, scale);
            ctx.strokeStyle = '#090d16'; ctx.lineWidth = 2.2;
            ctx.fillStyle = nightTint ? '#3b2313' : '#6b4423';
            ctx.beginPath(); ctx.moveTo(-12, 0); ctx.lineTo(-8, -105); ctx.lineTo(8, -105); ctx.lineTo(12, 0); ctx.closePath(); ctx.fill(); ctx.stroke();
            ctx.fillStyle = nightTint ? '#163824' : '#2f6b32';
            [[-28, -110, 32], [28, -110, 32], [0, -138, 40]].forEach(([cx, cy, cr]) => {
                ctx.beginPath(); ctx.arc(cx, cy, cr, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            });
            ctx.restore();
        }

        function drawVillageCharacter(ctx, idObj, opts, t) {
            const { x, y, facing = 1, scale = 1.0, pose = 'idle', emotion = 'happy', isSpeaking = false, mouthOpen = 0, warmLight = 0 } = opts;
            const bodyW = idObj.bodyW || 16, headR = idObj.headR || 21.5;
            const outline = idObj.outline || '#14100c';
            ctx.fillStyle = 'rgba(9, 13, 22, 0.36)';
            ctx.beginPath(); ctx.ellipse(x, y, (bodyW + 3) * scale, 5.5 * scale, 0, 0, Math.PI * 2); ctx.fill();
            ctx.save(); ctx.translate(x, y); ctx.scale(scale, scale);
            ctx.strokeStyle = outline; ctx.lineWidth = 2.3; ctx.lineCap = 'round';
            ctx.beginPath(); ctx.moveTo(-6, -32); ctx.lineTo(-6, -2); ctx.moveTo(6, -32); ctx.lineTo(6, -2); ctx.stroke();
            ctx.fillStyle = idObj.sandal || '#78350f';
            ctx.beginPath(); ctx.ellipse(-6 + facing * 2, -1.5, 5, 2.3, 0, 0, Math.PI * 2); ctx.ellipse(6 + facing * 2, -1.5, 5, 2.3, 0, 0, Math.PI * 2); ctx.fill();

            ctx.save(); ctx.translate(0, -60);
            ctx.beginPath(); ctx.roundRect(-bodyW, -28, bodyW * 2, 56, bodyW);
            ctx.fillStyle = idObj.top || '#f59e0b'; ctx.fill();
            ctx.save(); ctx.clip();
            ctx.fillStyle = idObj.topShade || '#d97706'; ctx.fillRect(5, -28, bodyW, 56);
            ctx.fillStyle = idObj.hem || '#f8fafc'; ctx.fillRect(-bodyW - 2, 16, bodyW * 2 + 4, 14);
            if (idObj.elderly) {
                ctx.strokeStyle = '#fef3c7'; ctx.lineWidth = 3;
                ctx.beginPath(); ctx.moveTo(-bodyW, -16); ctx.lineTo(bodyW, 12); ctx.stroke();
            }
            ctx.restore();
            ctx.strokeStyle = outline; ctx.lineWidth = 2.2;
            ctx.beginPath(); ctx.roundRect(-bodyW, -28, bodyW * 2, 56, bodyW); ctx.stroke();
            ctx.fillStyle = '#f8fafc';
            ctx.beginPath(); ctx.moveTo(-6, -27); ctx.lineTo(0, -18); ctx.lineTo(6, -27); ctx.closePath(); ctx.fill(); ctx.stroke();

            ctx.strokeStyle = outline; ctx.lineWidth = 2.2;
            if (pose === 'holdLamp') {
                ctx.beginPath(); ctx.moveTo(-10, -12); ctx.quadraticCurveTo(4 * facing, -4, 18 * facing, -10);
                ctx.moveTo(10, -12); ctx.quadraticCurveTo(16 * facing, -4, 22 * facing, -10); ctx.stroke();
            } else if (pose === 'blessHands') {
                const wave = Math.sin(t * 5) * 2;
                ctx.beginPath(); ctx.moveTo(-10, -12); ctx.quadraticCurveTo(-12, 4, -8, 14);
                ctx.moveTo(10, -12); ctx.quadraticCurveTo(22 * facing, -22, 24 * facing, -34 + wave); ctx.stroke();
            } else if (pose === 'lapHands') {
                ctx.beginPath(); ctx.moveTo(-10, -12); ctx.quadraticCurveTo(-8, 4, -2, 6);
                ctx.moveTo(10, -12); ctx.quadraticCurveTo(8, 4, 2, 6); ctx.stroke();
            } else {
                ctx.beginPath(); ctx.moveTo(-10, -12); ctx.quadraticCurveTo(-12, 4, -8, 15);
                ctx.moveTo(10, -12); ctx.quadraticCurveTo(12, 4, 8, 15); ctx.stroke();
            }
            ctx.restore();

            ctx.save(); ctx.translate(0, -112);
            if (idObj.elderly) {
                ctx.fillStyle = idObj.hair || '#e2e8f0'; ctx.strokeStyle = outline; ctx.lineWidth = 2;
                ctx.beginPath(); ctx.arc(-facing * 18, -6, 8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            }
            ctx.beginPath(); ctx.arc(0, 0, headR, 0, Math.PI * 2);
            ctx.fillStyle = idObj.skin || '#f2b880'; ctx.fill();
            ctx.save(); ctx.clip();
            ctx.fillStyle = idObj.skinShade || '#dc995d'; ctx.fillRect(8, -25, 18, 52);
            ctx.fillStyle = idObj.hair || '#1a1412';
            ctx.beginPath(); ctx.ellipse(0, -17, headR + 2, 10.5, 0, 0, Math.PI * 2); ctx.fill();
            if (warmLight > 0) {
                ctx.fillStyle = `rgba(254, 240, 138, ${0.32 * warmLight})`;
                ctx.fillRect(-headR, -headR, headR * 2, headR * 2);
            }
            ctx.restore();
            ctx.strokeStyle = outline; ctx.lineWidth = 2.2;
            ctx.beginPath(); ctx.arc(0, 0, headR, 0, Math.PI * 2); ctx.stroke();
            if (idObj.elderly) {
                ctx.fillStyle = '#dc2626'; ctx.beginPath(); ctx.arc(facing * 1.5, -8, 2.2, 0, Math.PI * 2); ctx.fill();
            }
            const gazeX = facing * 1.5;
            ctx.fillStyle = outline;
            ctx.beginPath(); ctx.ellipse(-6 + gazeX, -2, 2.0, 3.2, 0, 0, Math.PI * 2); ctx.ellipse(6 + gazeX, -2, 2.0, 3.2, 0, 0, Math.PI * 2); ctx.fill();
            if (emotion === 'happyTears') {
                ctx.fillStyle = '#7dd3fc';
                const tearY = 3 + ((t * 16) % 10);
                ctx.beginPath(); ctx.arc(-7 + gazeX, tearY, 2.2, 0, Math.PI * 2); ctx.arc(7 + gazeX, tearY, 2.2, 0, Math.PI * 2); ctx.fill();
            }
            ctx.beginPath();
            if (emotion === 'sad') {
                ctx.moveTo(-10 + gazeX, -7); ctx.lineTo(-4 + gazeX, -10);
                ctx.moveTo(10 + gazeX, -7); ctx.lineTo(4 + gazeX, -10);
            } else {
                ctx.moveTo(-9 + gazeX, -8.5); ctx.lineTo(-4 + gazeX, -9);
                ctx.moveTo(9 + gazeX, -8.5); ctx.lineTo(4 + gazeX, -9);
            }
            ctx.stroke();
            if (isSpeaking && mouthOpen > 0.16) {
                ctx.fillStyle = '#991b1b';
                ctx.beginPath(); ctx.ellipse(gazeX, 10, 4.5, 2 + mouthOpen * 3.8, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            } else if (emotion === 'sad') {
                ctx.beginPath(); ctx.arc(gazeX, 13, 4.8, Math.PI * 1.15, Math.PI * 1.85); ctx.stroke();
            } else {
                ctx.beginPath(); ctx.arc(gazeX, 8.5, 5.2, Math.PI * 0.15, Math.PI * 0.85); ctx.stroke();
            }
            ctx.restore();
            ctx.restore();
        }

        function drawNightVillageSkyAndGround(ctx, t, darknessAlpha = 0.0) {
            const sky = ctx.createLinearGradient(0, 0, 0, 420);
            sky.addColorStop(0, '#060914'); sky.addColorStop(0.55, '#0f1b38'); sky.addColorStop(1, '#1e293b');
            ctx.fillStyle = sky; ctx.fillRect(0, 0, 360, 420);
            ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
            [[38, 68], [98, 48], [165, 82], [235, 55], [312, 92], [56, 145], [135, 165], [275, 155], [82, 210], [215, 195]].forEach(([sx, sy], i) => {
                ctx.beginPath(); ctx.arc(sx, sy, 1.2 + Math.sin(t * 4 + i) * 0.5, 0, Math.PI * 2); ctx.fill();
            });
            ctx.fillStyle = '#fef9c3'; ctx.beginPath(); ctx.arc(286, 84, 20, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = '#090f24'; ctx.beginPath(); ctx.arc(278, 79, 18, 0, Math.PI * 2); ctx.fill();
            ctx.fillStyle = '#0d1926';
            ctx.beginPath(); ctx.moveTo(0, 420); ctx.quadraticCurveTo(120, 355, 240, 390);
            ctx.quadraticCurveTo(300, 405, 360, 375); ctx.lineTo(360, 420); ctx.closePath(); ctx.fill();
            const ground = ctx.createLinearGradient(0, 410, 0, 640);
            ground.addColorStop(0, '#1e241b'); ground.addColorStop(1, '#0f130d');
            ctx.fillStyle = ground; ctx.fillRect(0, 410, 360, 230);
            ctx.fillStyle = '#2d261e';
            ctx.beginPath(); ctx.moveTo(155, 415); ctx.lineTo(205, 415); ctx.lineTo(310, 640); ctx.lineTo(50, 640); ctx.closePath(); ctx.fill();
            if (darknessAlpha > 0) { ctx.fillStyle = `rgba(4, 6, 12, ${darknessAlpha})`; ctx.fillRect(0, 0, 360, 640); }
        }

        function renderDynamicClipScene(ctx, clip, lt, clipSrcDur, isSpeaking, mouthOpen) {
            const env = clip.env || 'villageNight';
            const zoom = clip.zoom || 1.0;
            const showProp = clip.showProp || 'lamp';
            const poseA = clip.poseA || 'idle';
            const emoA = clip.emotionA || 'happy';
            const poseB = clip.poseB || 'lapHands';
            const emoB = clip.emotionB || 'happy';

            ctx.save();
            if (zoom > 1.0) { ctx.translate(180, 320); ctx.scale(zoom, zoom); ctx.translate(-180, -320); }

            if (env === 'hutInterior') {
                const wallG = ctx.createLinearGradient(0, 0, 0, 460);
                wallG.addColorStop(0, '#291a10'); wallG.addColorStop(1, '#4a2e1b');
                ctx.fillStyle = wallG; ctx.fillRect(0, 0, 360, 460);
                ctx.fillStyle = '#1f140c'; ctx.fillRect(0, 460, 360, 180);
                ctx.fillStyle = '#050811'; ctx.strokeStyle = '#14100c'; ctx.lineWidth = 2.5;
                ctx.fillRect(42, 125, 96, 105); ctx.strokeRect(42, 125, 96, 105);
                ctx.fillStyle = '#5c3317';
                ctx.fillRect(205, 425, 110, 16); ctx.strokeRect(205, 425, 110, 16);
                if (showProp === 'lamp') {
                    const rg = ctx.createRadialGradient(232, 392, 10, 232, 392, 240);
                    rg.addColorStop(0, 'rgba(253, 224, 71, 0.35)'); rg.addColorStop(1, 'rgba(253, 224, 71, 0)');
                    ctx.fillStyle = rg; ctx.fillRect(0, 0, 360, 640);
                }
                drawVillageCharacter(ctx, CHARACTERS.charA, { x: 158, y: 492, facing: 1, scale: 1.22, pose: poseA, emotion: emoA, warmLight: showProp === 'lamp' ? 1 : 0, isSpeaking, mouthOpen }, lt);
                if (showProp === 'lamp') drawGlowingDiya(ctx, 238, 422, 1.25, true, lt);
            } else if (env === 'sunriseMeadow' || env === 'villageDay') {
                const sunriseFrac = env === 'villageDay' ? 1.0 : smoothstep(1.0, Math.max(3, clipSrcDur * 0.8), lt);
                const sky = ctx.createLinearGradient(0, 0, 0, 420);
                sky.addColorStop(0, env === 'villageDay' ? '#0284c7' : '#1d4ed8');
                sky.addColorStop(0.5, env === 'villageDay' ? '#7dd3fc' : '#f97316');
                sky.addColorStop(1, '#fef9c3');
                ctx.fillStyle = sky; ctx.fillRect(0, 0, 360, 420);
                const sunY = lerp(390, 200, sunriseFrac);
                const sg = ctx.createRadialGradient(180, sunY, 12, 180, sunY, 130);
                sg.addColorStop(0, '#fff'); sg.addColorStop(0.4, 'rgba(254, 240, 138, 0.85)'); sg.addColorStop(1, 'rgba(251, 146, 60, 0)');
                ctx.fillStyle = sg; ctx.beginPath(); ctx.arc(180, sunY, 130, 0, Math.PI * 2); ctx.fill();
                const meadow = ctx.createLinearGradient(0, 410, 0, 640);
                meadow.addColorStop(0, '#3f6236'); meadow.addColorStop(1, '#1e3a29');
                ctx.fillStyle = meadow; ctx.fillRect(0, 410, 360, 230);
                drawVillageTree(ctx, 36, 445, 0.85, false); drawVillageTree(ctx, 326, 445, 0.85, false);
                drawVillageHut(ctx, 84, 455, 0.85, 1.0); drawVillageHut(ctx, 276, 455, 0.85, 1.0);
                drawVillageCharacter(ctx, CHARACTERS.charA, { x: 146, y: 492, facing: 1, scale: 1.12, pose: poseA, emotion: emoA, warmLight: 1.0, isSpeaking, mouthOpen }, lt);
                drawVillageCharacter(ctx, CHARACTERS.charB, { x: 218, y: 492, facing: -1, scale: 1.12, pose: poseB, emotion: emoB, warmLight: 1.0 }, lt);
                if (showProp === 'lamp') drawGlowingDiya(ctx, 182, 434, 1.05, true, lt);
            } else {
                const darkAlpha = env === 'stormyNight' ? 0.28 : 0.1;
                drawNightVillageSkyAndGround(ctx, lt, darkAlpha);
                drawVillageTree(ctx, 42, 445, 0.9, true);
                drawVillageHut(ctx, 266, 465, 1.02, env === 'sunsetPath' || env === 'templeLamp' ? 0.9 : 0.0);
                if (env === 'templeLamp' || env === 'sunsetPath') {
                    ctx.fillStyle = '#fef08a';
                    for (let p = 0; p < 14; p++) {
                        const px = 80 + ((p * 43 + lt * 12) % 210);
                        const py = 270 + Math.sin(lt * 2.5 + p) * 45 + (p % 4) * 24;
                        ctx.beginPath(); ctx.arc(px, py, 2.0, 0, Math.PI * 2); ctx.fill();
                    }
                }
                const walkX = env === 'villageNight' ? 136 : lerp(108, 138, Math.min(1, lt / 4));
                drawVillageCharacter(ctx, CHARACTERS.charA, { x: walkX, y: 492, facing: 1, scale: 1.15, pose: poseA, emotion: emoA, warmLight: showProp === 'lamp' ? 1 : 0, isSpeaking, mouthOpen }, lt);
                drawVillageCharacter(ctx, CHARACTERS.charB, { x: 238, y: 492, facing: -1, scale: 1.15, pose: poseB, emotion: emoB, warmLight: env === 'sunsetPath' || env === 'templeLamp' ? 0.9 : 0 }, lt);
                if (showProp === 'lamp') drawGlowingDiya(ctx, 186, 424, 1.2, true, lt);
            }

            // Intro Title Card on first clip
            if (clip.uid === STORY.clips[0]?.uid && lt < 3.6) {
                const alpha = lt > 2.8 ? Math.max(0, 1 - (lt - 2.8) / 0.8) : 1;
                ctx.save();
                ctx.globalAlpha = alpha;
                ctx.translate(180, 148);
                ctx.fillStyle = 'rgba(9, 13, 24, 0.84)';
                ctx.strokeStyle = '#facc15'; ctx.lineWidth = 2;
                ctx.beginPath(); ctx.roundRect(-152, -28, 304, 56, 12); ctx.fill(); ctx.stroke();
                ctx.fillStyle = '#fef08a';
                ctx.font = '800 14px "Noto Sans Devanagari", sans-serif';
                ctx.textAlign = 'center';
                ctx.fillText(STORY.title.slice(0, 34), 0, 5);
                ctx.restore();
            }

            drawBrandTag(ctx);
            ctx.restore();
        }

        function renderActiveClipAtVideoTime(ctx, videoT) {
            const info = getClipAtVideoTime(videoT);
            const c = info.clip;
            const localSrcTime = c.srcStart + info.offsetInPlay * (c.speed || 1.0);
            const totalSrcEnd = c.srcStart + c.srcDuration;
            const beat = STORY.beats.find(b => videoT >= b.start && videoT < b.end) || null;
            let mouthOpen = 0;
            if (beat) {
                const words = getBeatText(beat).split(/\s+/);
                const frac = Math.min(0.999, (videoT - beat.start) / Math.max(0.1, beat.end - beat.start));
                const wIdx = Math.floor(frac * words.length);
                mouthOpen = Math.sin(((frac * words.length) - wIdx) * Math.PI);
            }
            renderDynamicClipScene(ctx, c, localSrcTime, totalSrcEnd, Boolean(beat), mouthOpen);
        }

        function wrapLines(ctx, words, maxW) {
            const lines = [];
            let cur = [], curW = 0;
            const spW = ctx.measureText(' ').width;
            words.forEach((word, idx) => {
                const ww = ctx.measureText(word).width;
                if (cur.length > 0 && curW + spW + ww > maxW) {
                    lines.push(cur); cur = [{ word, idx }]; curW = ww;
                } else {
                    cur.push({ word, idx }); curW += (cur.length > 1 ? spW : 0) + ww;
                }
            });
            if (cur.length) lines.push(cur);
            return lines;
        }

        function drawHindiSubtitles(ctx, videoT) {
            if (!studioState.subtitleEnabled) return;
            const beat = STORY.beats.find(b => videoT >= b.start && videoT < b.end);
            if (!beat) return;
            const words = getBeatText(beat).trim().split(/\s+/).filter(Boolean);
            if (!words.length) return;
            const dur = Math.max(0.1, beat.end - beat.start);
            const activeWordIdx = Math.min(words.length - 1, Math.floor(((videoT - beat.start) / dur) * words.length));
            const posY = (studioState.subtitleYPercent / 100) * 640;
            const fs = studioState.subtitleFontSize;

            ctx.save();
            ctx.translate(180, posY);
            ctx.font = `800 ${fs}px "Noto Sans Devanagari", "Nirmala UI", sans-serif`;
            const allLines = wrapLines(ctx, words, 316);
            let activeLine = 0;
            allLines.forEach((ln, i) => { if (ln.some(tk => tk.idx === activeWordIdx)) activeLine = i; });
            const startLine = Math.max(0, Math.min(allLines.length - 2, activeLine - (activeLine % 2)));
            const visLines = allLines.slice(startLine, startLine + 2);
            const spW = ctx.measureText(' ').width;
            const lineWidths = visLines.map(ln => ln.reduce((s, tk, i) => s + ctx.measureText(tk.word).width + (i > 0 ? spW : 0), 0));
            const maxLineW = Math.max(...lineWidths, 60);
            const lineStep = fs * 1.42;
            const firstY = visLines.length === 1 ? 0 : -(visLines.length - 1) * lineStep * 0.5;

            if (studioState.subtitleStyle === 'darkPill') {
                const pillW = Math.min(344, maxLineW + 28), pillH = visLines.length * lineStep + 14;
                ctx.fillStyle = 'rgba(8, 10, 18, 0.72)';
                ctx.beginPath(); ctx.roundRect(-pillW * 0.5, -pillH * 0.5, pillW, pillH, 10); ctx.fill();
            }

            ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
            visLines.forEach((ln, li) => {
                let cx = -lineWidths[li] * 0.5;
                const dy = firstY + li * lineStep;
                ln.forEach(tk => {
                    const isSpk = tk.idx === activeWordIdx;
                    ctx.lineWidth = 4.2; ctx.strokeStyle = 'rgba(0, 0, 0, 0.92)';
                    ctx.strokeText(tk.word, cx, dy);
                    ctx.fillStyle = (studioState.subtitleStyle === 'karaoke' && isSpk) ? '#fef08a' : '#ffffff';
                    ctx.fillText(tk.word, cx, dy);
                    cx += ctx.measureText(tk.word).width + spW;
                });
            });
            ctx.restore();
        }

        function renderCompositeFrame(ctx, targetW, targetH, videoElapsedSec, cueState) {
            if (cueState) triggerLiveAudioCues(videoElapsedSec, cueState);
            ctx.save();
            ctx.scale(targetW / 360, targetW / 360);
            renderActiveClipAtVideoTime(ctx, videoElapsedSec);
            drawHindiSubtitles(ctx, videoElapsedSec);
            ctx.restore();
        }

        // Timeline & Editor
        function drawAudioWaveformStrip(totalWidthPx, totalDurSec) {
            waveCanvas.width = Math.max(100, Math.round(totalWidthPx));
            waveCanvas.height = 30;
            waveCtx.clearRect(0, 0, waveCanvas.width, 30);
            const bars = Math.max(20, Math.floor(waveCanvas.width / 4));
            for (let i = 0; i < bars; i++) {
                const tAtBar = (i / bars) * totalDurSec;
                let amp = 0.14;
                if (waveformPeaks) {
                    const audT = tAtBar - studioState.audioOffset + studioState.audioTrimStart;
                    if (loadedAudioBuffer && audT >= 0 && audT <= loadedAudioBuffer.duration) {
                        const idx = Math.min(waveformPeaks.length - 1, Math.floor((audT / loadedAudioBuffer.duration) * waveformPeaks.length));
                        amp = Math.max(0.15, waveformPeaks[idx]);
                    } else amp = 0.05;
                } else {
                    const hasSpeech = STORY.beats.some(b => tAtBar >= b.start && tAtBar <= b.end);
                    amp = hasSpeech ? (0.35 + Math.abs(Math.sin(i * 0.9)) * 0.55) : 0.14;
                }
                const h = Math.max(3, amp * 24);
                waveCtx.fillStyle = loadedAudioBuffer ? '#4ade80' : '#fbbf24';
                waveCtx.fillRect(i * 4 + 1, (30 - h) * 0.5, 2.2, h);
            }
        }

        function renderInShotTimeline() {
            const pxPerSec = studioState.timelineZoomPx;
            const totalDur = getTotalVideoDuration();
            const totalW = Math.max(440, Math.ceil(totalDur * pxPerSec) + 40);
            inshotTracksInner.style.width = `${totalW}px`;
            inshotRuler.innerHTML = '';
            for (let s = 0; s <= Math.ceil(totalDur); s += 2) {
                const tick = document.createElement('div');
                tick.className = 'ruler-tick'; tick.style.left = `${s * pxPerSec}px`; tick.textContent = `${s}s`;
                inshotRuler.appendChild(tick);
            }
            inshotVideoTrack.innerHTML = '';
            let cursor = 0;
            STORY.clips.forEach((clip, idx) => {
                const pDur = getClipPlayDuration(clip);
                const leftPx = cursor * pxPerSec;
                const widthPx = Math.max(36, pDur * pxPerSec);
                cursor += pDur;
                const tpl = ENV_TEMPLATES[clip.env] || ENV_TEMPLATES.villageNight;
                const isSel = clip.uid === studioState.selectedClipUid;
                const spd = clip.speed || 1.0;
                const block = document.createElement('div');
                block.className = `v-clip-block${isSel ? ' selected' : ''}`;
                block.style.left = `${leftPx}px`; block.style.width = `${widthPx - 2}px`;
                block.style.background = clip.color || tpl.color;
                block.innerHTML = `
                    <div class="trim-handle left" data-edge="left">◀</div>
                    <div class="v-clip-title">#${idx + 1} ${clip.title}</div>
                    <div class="v-clip-badges">
                        <span class="spd-tag ${spd > 1.02 ? 'fast' : (spd < 0.98 ? 'slow' : '')}">${spd.toFixed(1)}x</span>
                        <span class="dur-tag">${pDur.toFixed(1)}s</span>
                    </div>
                    <div class="trim-handle right" data-edge="right">▶</div>
                `;
                block.addEventListener('mousedown', e => {
                    const handle = e.target.closest('.trim-handle');
                    studioState.selectedClipUid = clip.uid;
                    syncSelectedClipInspector();
                    if (handle) { e.stopPropagation(); startTrimDrag(e, clip, handle.dataset.edge); }
                    else renderInShotTimeline();
                });
                inshotVideoTrack.appendChild(block);
            });
            drawAudioWaveformStrip(totalW, totalDur);
            inshotSubsTrack.innerHTML = '';
            STORY.beats.forEach(b => {
                const pill = document.createElement('div');
                pill.className = 'sub-pill-block';
                pill.style.left = `${b.start * pxPerSec}px`;
                pill.style.width = `${Math.max(20, (b.end - b.start) * pxPerSec) - 2}px`;
                pill.textContent = getBeatText(b);
                inshotSubsTrack.appendChild(pill);
            });
            updateInShotPlayheadUI();
        }

        function startTrimDrag(downEvent, clip, edge) {
            const startX = downEvent.clientX, initSrcStart = clip.srcStart, initSrcDur = clip.srcDuration, spd = clip.speed || 1.0;
            const onMove = me => {
                const deltaSec = ((me.clientX - startX) / studioState.timelineZoomPx) * spd;
                if (edge === 'right') clip.srcDuration = Math.max(0.4, Math.min(30, roundTenth(initSrcDur + deltaSec)));
                else {
                    const shift = Math.max(-initSrcStart, Math.min(initSrcDur - 0.4, roundTenth(deltaSec)));
                    clip.srcStart = roundTenth(initSrcStart + shift);
                    clip.srcDuration = roundTenth(initSrcDur - shift);
                }
                renderInShotTimeline(); refreshNow();
            };
            const onUp = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
            window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);
        }

        function updateInShotPlayheadUI() {
            inshotPlayhead.style.left = `${elapsed * studioState.timelineZoomPx}px`;
            $('inshotPlayheadTime').textContent = `0${formatClock(elapsed)}.${Math.floor((elapsed % 1) * 10)}`;
            const activeInfo = getClipAtVideoTime(elapsed);
            const spd = activeInfo.clip ? (activeInfo.clip.speed || 1.0) : 1.0;
            const chip = $('liveClipSpdBadge');
            chip.textContent = `${spd.toFixed(1)}x`;
            chip.className = `live-spd-chip${spd > 1.02 ? ' fast' : (spd < 0.98 ? ' slow' : '')}`;
        }

        let isScrubbingInShot = false;
        function scrubInShotAtClientX(clientX) {
            const rect = inshotScroll.getBoundingClientRect();
            const totalDur = getTotalVideoDuration();
            elapsed = Math.max(0, Math.min(totalDur, ((clientX - rect.left) + inshotScroll.scrollLeft) / studioState.timelineZoomPx));
            const activeInfo = getClipAtVideoTime(elapsed);
            if (activeInfo.clip && activeInfo.clip.uid !== studioState.selectedClipUid) {
                studioState.selectedClipUid = activeInfo.clip.uid;
                syncSelectedClipInspector(); renderInShotTimeline();
            }
            isEnded = false; adCard.classList.remove('is-ended'); liveCue.triggered.clear();
            if (loadedAudioBuffer && !isPaused) playLoadedBufferFrom(elapsed);
            renderCompositeFrame(previewCtx, PREVIEW_W, PREVIEW_H, elapsed, liveCue);
            updateHUD(); updateInShotPlayheadUI();
        }
        inshotScroll.addEventListener('mousedown', e => { if (!e.target.closest('.trim-handle')) { isScrubbingInShot = true; ensureAudio(); scrubInShotAtClientX(e.clientX); } });
        window.addEventListener('mousemove', e => { if (isScrubbingInShot) scrubInShotAtClientX(e.clientX); });
        window.addEventListener('mouseup', () => { isScrubbingInShot = false; });

        function syncSelectedClipInspector() {
            const clip = getSelectedClip();
            if (!clip) return;
            const idx = STORY.clips.findIndex(c => c.uid === clip.uid) + 1;
            const spd = clip.speed || 1.0;
            $('selClipHeaderLbl').textContent = `Clip #${idx} (${clip.title})`;
            $('selClipSpdVal').textContent = `${spd.toFixed(2)}x`;
            $('clipSpeedRange').value = spd;
            $('clipEnvSel').value = clip.env || 'villageNight';
            $('clipPropSel').value = clip.showProp || 'lamp';
            $('clipSpeedPresets').querySelectorAll('.spd-pill').forEach(p => {
                p.classList.toggle('active', Math.abs(parseFloat(p.dataset.spd) - spd) < 0.01);
            });
        }

        function renderSubtitleLinesEditor() {
            $('lineCountBadge').textContent = `${STORY.beats.length} Lines`;
            subLinesList.innerHTML = '';
            const totalDur = getTotalVideoDuration();
            STORY.beats.forEach((beat, idx) => {
                const row = document.createElement('div');
                row.className = `sub-row${elapsed >= beat.start && elapsed < beat.end ? ' is-current' : ''}`;
                row.dataset.uid = beat.uid;
                row.innerHTML = `
                    <div class="sub-row-top">
                        <div class="row-left-grp"><span class="row-idx">#${idx + 1}</span><button class="seek-line-btn" data-act="seek">▶</button></div>
                        <div class="shift-grp"><button class="sm-btn" data-act="shiftMinus">-0.2s</button><button class="sm-btn" data-act="shiftPlus">+0.2s</button></div>
                        <div class="time-inputs">
                            <input type="number" class="time-num" data-field="start" step="0.1" min="0" max="${totalDur}" value="${beat.start.toFixed(1)}" />
                            <span>–</span>
                            <input type="number" class="time-num" data-field="end" step="0.1" min="0.1" max="${totalDur}" value="${beat.end.toFixed(1)}" />
                        </div>
                        <div style="display:flex; gap:3px;"><button class="sm-btn" style="background:#15803d;" data-act="addBelow">+</button><button class="sm-btn del" data-act="delete">✕</button></div>
                    </div>
                    <textarea class="sub-line-txt" rows="2">${getBeatText(beat)}</textarea>
                `;
                const txtArea = row.querySelector('.sub-line-txt');
                txtArea.addEventListener('input', () => {
                    beat.customText = txtArea.value; cachedBlob = cachedQuality = null; updateDownloadLabel();
                    renderInShotTimeline(); renderCompositeFrame(previewCtx, PREVIEW_W, PREVIEW_H, elapsed, null);
                });
                row.querySelectorAll('.time-num').forEach(inp => {
                    inp.addEventListener('change', () => {
                        const val = parseFloat(inp.value);
                        if (!isNaN(val)) {
                            if (inp.dataset.field === 'start') {
                                beat.start = Math.min(totalDur, roundTenth(val));
                                if (beat.end <= beat.start) beat.end = Math.min(totalDur, roundTenth(beat.start + 0.5));
                            } else beat.end = Math.max(roundTenth(beat.start + 0.2), Math.min(totalDur, roundTenth(val)));
                            renderSubtitleLinesEditor(); renderInShotTimeline(); refreshNow();
                        }
                    });
                });
                row.addEventListener('click', e => {
                    const btn = e.target.closest('button'); if (!btn) return;
                    const act = btn.dataset.act;
                    if (act === 'seek') {
                        ensureAudio(); elapsed = Math.min(totalDur - 0.05, beat.start + 0.02);
                        isEnded = false; adCard.classList.remove('is-ended'); liveCue.triggered.clear();
                        if (loadedAudioBuffer && !isPaused) playLoadedBufferFrom(elapsed);
                        refreshNow();
                    } else if (act === 'shiftMinus' || act === 'shiftPlus') {
                        const d = act === 'shiftMinus' ? Math.max(-beat.start, -0.2) : Math.min(totalDur - beat.end, 0.2);
                        beat.start = roundTenth(beat.start + d); beat.end = roundTenth(beat.end + d);
                        renderSubtitleLinesEditor(); renderInShotTimeline(); refreshNow();
                    } else if (act === 'addBelow') {
                        const ns = roundTenth(beat.end), ne = roundTenth(Math.min(totalDur, ns + 3.0));
                        STORY.beats.splice(idx + 1, 0, { uid: nextUid('b'), start: ns, end: Math.max(ns + 0.5, ne), hindi: 'नई पंक्ति...', customText: 'नई पंक्ति...' });
                        renderSubtitleLinesEditor(); renderInShotTimeline(); refreshNow();
                    } else if (act === 'delete') {
                        STORY.beats.splice(idx, 1); renderSubtitleLinesEditor(); renderInShotTimeline(); refreshNow();
                    }
                });
                subLinesList.appendChild(row);
            });
        }

        function highlightCurrentSubtitleRow() {
            const activeBeat = STORY.beats.find(b => elapsed >= b.start && elapsed < b.end);
            const activeUid = activeBeat ? activeBeat.uid : null;
            subLinesList.querySelectorAll('.sub-row').forEach(el => el.classList.toggle('is-current', el.dataset.uid === activeUid));
        }

        // Draggable Drawer
        let isDraggingPanel = false, dragOffX = 0, dragOffY = 0;
        drawerDragHeader.addEventListener('mousedown', e => {
            if (e.target.closest('button')) return;
            isDraggingPanel = true; studioState.hasUserDraggedPanel = true;
            const rect = studioDrawer.getBoundingClientRect();
            dragOffX = e.clientX - rect.left; dragOffY = e.clientY - rect.top;
            studioDrawer.style.right = 'auto'; studioDrawer.style.left = `${rect.left}px`; studioDrawer.style.top = `${rect.top}px`;
            e.preventDefault();
        });
        window.addEventListener('mousemove', e => {
            if (!isDraggingPanel) return;
            const maxLeft = Math.max(8, window.innerWidth - studioDrawer.offsetWidth - 8);
            const maxTop = Math.max(8, window.innerHeight - 60);
            studioDrawer.style.left = `${Math.max(8, Math.min(maxLeft, e.clientX - dragOffX))}px`;
            studioDrawer.style.top = `${Math.max(8, Math.min(maxTop, e.clientY - dragOffY))}px`;
        });
        window.addEventListener('mouseup', () => { isDraggingPanel = false; });

        function switchStudioTab(tabName) {
            studioState.activeTab = tabName;
            shadow.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tabName));
            shadow.querySelectorAll('.tab-pane').forEach(p => p.classList.toggle('active', p.id === `pane_${tabName}`));
            if (tabName === 'video') { syncSelectedClipInspector(); renderInShotTimeline(); }
            if (tabName === 'subtitles') renderSubtitleLinesEditor();
        }
        shadow.querySelectorAll('.tab-btn').forEach(btn => { btn.onclick = () => switchStudioTab(btn.dataset.tab); });

        function toggleSettingsPanel(forceState = null) {
            const willOpen = forceState !== null ? forceState : !studioDrawer.classList.contains('is-open');
            studioDrawer.classList.toggle('is-open', willOpen);
            adCard.classList.toggle('settings-open', willOpen);
            adBackdrop.classList.toggle('panel-docked-right', willOpen);
            if (willOpen) {
                syncSelectedClipInspector(); renderInShotTimeline(); renderSubtitleLinesEditor();
                if (!studioState.hasUserDraggedPanel) {
                    requestAnimationFrame(() => {
                        const cardRect = adCard.getBoundingClientRect();
                        const panelW = studioDrawer.offsetWidth || 490;
                        const idealLeft = Math.min(window.innerWidth - panelW - 14, cardRect.right + 16);
                        studioDrawer.style.right = 'auto';
                        studioDrawer.style.left = `${Math.max(12, idealLeft)}px`;
                        studioDrawer.style.top = `${Math.max(14, cardRect.top)}px`;
                    });
                }
            }
        }

        // Standard ISO-BMFF MP4 Muxer
        class StandardMP4Muxer {
            constructor(width, height, fps, durationSec, avcDescription, aacDescription) {
                this.width = width; this.height = height; this.fps = fps; this.durationSec = durationSec;
                this.avcDesc = avcDescription ? new Uint8Array(avcDescription) : new Uint8Array([1, 0x42, 0, 0x2a, 0xff, 0xe1, 0, 0, 1, 0, 0]);
                this.aacDesc = aacDescription ? new Uint8Array(aacDescription) : new Uint8Array([0x12, 0x10]);
                this.videoSamples = []; this.audioSamples = [];
            }
            static u32(v) { return new Uint8Array([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]); }
            static u24(v) { return new Uint8Array([(v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]); }
            static u16(v) { return new Uint8Array([(v >>> 8) & 0xff, v & 0xff]); }
            static str(s) { const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; }
            static cat(arrays) {
                const out = new Uint8Array(arrays.reduce((sum, a) => sum + a.length, 0));
                let off = 0; for (const a of arrays) { out.set(a, off); off += a.length; } return out;
            }
            static box(type, ...parts) {
                const payload = StandardMP4Muxer.cat(parts);
                return StandardMP4Muxer.cat([StandardMP4Muxer.u32(8 + payload.length), StandardMP4Muxer.str(type), payload]);
            }
            static fullBox(type, version, flags, ...parts) {
                return StandardMP4Muxer.box(type, new Uint8Array([version, (flags >>> 16) & 0xff, (flags >>> 8) & 0xff, flags & 0xff]), ...parts);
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
                const tkhd = StandardMP4Muxer.fullBox('tkhd', 0, 3, StandardMP4Muxer.u32(0), StandardMP4Muxer.u32(0), StandardMP4Muxer.u32(trackId), StandardMP4Muxer.u32(0), StandardMP4Muxer.u32(durMs), new Uint8Array(8), StandardMP4Muxer.u16(0), StandardMP4Muxer.u16(0), StandardMP4Muxer.u16(isAudio ? 0x0100 : 0), StandardMP4Muxer.u16(0), StandardMP4Muxer.unityMatrix(), StandardMP4Muxer.u32(isAudio ? 0 : ((this.width << 16) >>> 0)), StandardMP4Muxer.u32(isAudio ? 0 : ((this.height << 16) >>> 0)));
                const mdhd = StandardMP4Muxer.fullBox('mdhd', 0, 0, StandardMP4Muxer.u32(0), StandardMP4Muxer.u32(0), StandardMP4Muxer.u32(timescale), StandardMP4Muxer.u32(totalTicks), StandardMP4Muxer.u16(0x55c4), StandardMP4Muxer.u16(0));
                const hdlr = StandardMP4Muxer.fullBox('hdlr', 0, 0, StandardMP4Muxer.u32(0), StandardMP4Muxer.str(isAudio ? 'soun' : 'vide'), new Uint8Array(12), StandardMP4Muxer.str(isAudio ? 'SoundHandler\0' : 'VideoHandler\0'));
                const mediaHeader = isAudio ? StandardMP4Muxer.fullBox('smhd', 0, 0, StandardMP4Muxer.u16(0), StandardMP4Muxer.u16(0)) : StandardMP4Muxer.fullBox('vmhd', 0, 1, StandardMP4Muxer.u16(0), new Uint8Array(6));
                const dinf = StandardMP4Muxer.box('dinf', StandardMP4Muxer.fullBox('dref', 0, 0, StandardMP4Muxer.u32(1), StandardMP4Muxer.fullBox('url ', 0, 1)));
                const stts = StandardMP4Muxer.fullBox('stts', 0, 0, StandardMP4Muxer.u32(1), StandardMP4Muxer.u32(samples.length), StandardMP4Muxer.u32(sampleDelta));
                const stblChildren = [stsdBox, stts];
                if (!isAudio) {
                    const keyIndices = []; samples.forEach((s, idx) => { if (s.isKey) keyIndices.push(StandardMP4Muxer.u32(idx + 1)); });
                    if (!keyIndices.length) keyIndices.push(StandardMP4Muxer.u32(1));
                    stblChildren.push(StandardMP4Muxer.fullBox('stss', 0, 0, StandardMP4Muxer.u32(keyIndices.length), ...keyIndices));
                }
                const stsc = StandardMP4Muxer.fullBox('stsc', 0, 0, StandardMP4Muxer.u32(1), StandardMP4Muxer.u32(1), StandardMP4Muxer.u32(1), StandardMP4Muxer.u32(1));
                const stsz = StandardMP4Muxer.fullBox('stsz', 0, 0, StandardMP4Muxer.u32(0), StandardMP4Muxer.u32(samples.length), ...samples.map(s => StandardMP4Muxer.u32(s.data.length)));
                const stco = StandardMP4Muxer.fullBox('stco', 0, 0, StandardMP4Muxer.u32(offsetList.length), ...offsetList.map(o => StandardMP4Muxer.u32(o)));
                stblChildren.push(stsc, stsz, stco);
                return StandardMP4Muxer.box('trak', tkhd, StandardMP4Muxer.box('mdia', mdhd, hdlr, StandardMP4Muxer.box('minf', mediaHeader, dinf, StandardMP4Muxer.box('stbl', ...stblChildren))));
            }
            finalizeBlob() {
                const ftyp = StandardMP4Muxer.box('ftyp', StandardMP4Muxer.str('isom'), StandardMP4Muxer.u32(512), StandardMP4Muxer.str('isom'), StandardMP4Muxer.str('iso2'), StandardMP4Muxer.str('avc1'), StandardMP4Muxer.str('mp41'));
                const avc1 = StandardMP4Muxer.box('avc1', new Uint8Array(6), StandardMP4Muxer.u16(1), new Uint8Array(16), StandardMP4Muxer.u16(this.width), StandardMP4Muxer.u16(this.height), StandardMP4Muxer.u32(0x00480000), StandardMP4Muxer.u32(0x00480000), StandardMP4Muxer.u32(0), StandardMP4Muxer.u16(1), new Uint8Array(32), StandardMP4Muxer.u16(0x0018), StandardMP4Muxer.u16(0xffff), StandardMP4Muxer.box('avcC', this.avcDesc));
                const videoStsd = StandardMP4Muxer.fullBox('stsd', 0, 0, StandardMP4Muxer.u32(1), avc1);
                const asc = this.aacDesc;
                const esds = StandardMP4Muxer.fullBox('esds', 0, 0, StandardMP4Muxer.cat([new Uint8Array([0x03, 23 + asc.length]), StandardMP4Muxer.u16(0x0001), new Uint8Array([0x00]), new Uint8Array([0x04, 15 + asc.length, 0x40, 0x15]), StandardMP4Muxer.u24(0x001800), StandardMP4Muxer.u32(128000), StandardMP4Muxer.u32(128000), new Uint8Array([0x05, asc.length]), asc, new Uint8Array([0x06, 0x01, 0x02])]));
                const mp4a = StandardMP4Muxer.box('mp4a', new Uint8Array(6), StandardMP4Muxer.u16(1), new Uint8Array(8), StandardMP4Muxer.u16(2), StandardMP4Muxer.u16(16), StandardMP4Muxer.u16(0), StandardMP4Muxer.u16(0), StandardMP4Muxer.u32((44100 << 16) >>> 0), esds);
                const audioStsd = StandardMP4Muxer.fullBox('stsd', 0, 0, StandardMP4Muxer.u32(1), mp4a);
                const mdatChunks = [], videoOffsets = [], audioOffsets = [];
                let relOffset = 0;
                this.videoSamples.forEach(s => { videoOffsets.push(relOffset); mdatChunks.push(s.data); relOffset += s.data.length; });
                this.audioSamples.forEach(s => { audioOffsets.push(relOffset); mdatChunks.push(s.data); relOffset += s.data.length; });
                const buildMoov = baseOff => {
                    const durMs = Math.round((this.videoSamples.length / this.fps) * 1000);
                    const mvhd = StandardMP4Muxer.fullBox('mvhd', 0, 0, StandardMP4Muxer.u32(0), StandardMP4Muxer.u32(0), StandardMP4Muxer.u32(1000), StandardMP4Muxer.u32(durMs), StandardMP4Muxer.u32(0x00010000), StandardMP4Muxer.u16(0x0100), new Uint8Array(10), StandardMP4Muxer.unityMatrix(), new Uint8Array(24), StandardMP4Muxer.u32(this.audioSamples.length > 0 ? 3 : 2));
                    const tracks = [mvhd, this.buildTrackBox({ trackId: 1, isAudio: false, timescale: 30000, sampleDelta: Math.round(30000 / this.fps), samples: this.videoSamples, stsdBox: videoStsd, offsetList: videoOffsets.map(o => baseOff + o) })];
                    if (this.audioSamples.length > 0) tracks.push(this.buildTrackBox({ trackId: 2, isAudio: true, timescale: 44100, sampleDelta: 1024, samples: this.audioSamples, stsdBox: audioStsd, offsetList: audioOffsets.map(o => baseOff + o) }));
                    return StandardMP4Muxer.box('moov', ...tracks);
                };
                const dummyMoov = buildMoov(0);
                const finalMoov = buildMoov(ftyp.length + dummyMoov.length + 8);
                return new Blob([ftyp, finalMoov, StandardMP4Muxer.cat([StandardMP4Muxer.u32(8 + relOffset), StandardMP4Muxer.str('mdat')]), ...mdatChunks], { type: 'video/mp4' });
            }
        }

        let selectedQuality = '1080p', cachedBlob = null, cachedQuality = null, recordedExt = 'mp4', isExporting = false;

        async function exportWithWebCodecsMP4(qKey) {
            if (typeof window.VideoEncoder !== 'function' || typeof window.VideoFrame !== 'function') return null;
            const preset = QUALITY_PRESETS[qKey];
            const totalDur = getTotalVideoDuration();
            const totalFrames = Math.max(1, Math.round(totalDur * STORY.fps));
            const h264Candidates = qKey === '4k' ? ['avc1.420033', 'avc1.4d0033', 'avc1.640033'] : ['avc1.42002a', 'avc1.4d002a', 'avc1.64002a', 'avc1.42001f'];
            let chosenVideoConfig = null;
            for (const codec of h264Candidates) {
                const cfg = { codec, width: preset.width, height: preset.height, bitrate: preset.bitrate, framerate: STORY.fps, avc: { format: 'avc' } };
                try { const sup = await VideoEncoder.isConfigSupported(cfg); if (sup && sup.supported) { chosenVideoConfig = cfg; break; } } catch (e) {}
            }
            if (!chosenVideoConfig) return null;
            $('downloadBtn').textContent = 'Preparing Audio...';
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
                            output: (chunk, meta) => { if (meta?.decoderConfig?.description && !aacDescription) aacDescription = meta.decoderConfig.description; const bytes = new Uint8Array(chunk.byteLength); chunk.copyTo(bytes); encodedAudio.push(bytes); },
                            error: err => { encodeError = err; }
                        });
                        aEnc.configure(aacCfg);
                        const ch0 = offlineAudioBuf.getChannelData(0), ch1 = offlineAudioBuf.numberOfChannels > 1 ? offlineAudioBuf.getChannelData(1) : ch0;
                        for (let offset = 0; offset + 1024 <= ch0.length && !encodeError; offset += 1024) {
                            const planar = new Float32Array(2048);
                            planar.set(ch0.subarray(offset, offset + 1024), 0); planar.set(ch1.subarray(offset, offset + 1024), 1024);
                            const ad = new AudioData({ format: 'f32-planar', sampleRate: 44100, numberOfFrames: 1024, numberOfChannels: 2, timestamp: Math.round((offset / 44100) * 1_000_000), data: planar });
                            aEnc.encode(ad); ad.close();
                        }
                        await aEnc.flush(); aEnc.close();
                    }
                } catch (e) {}
            }
            const vEnc = new VideoEncoder({
                output: (chunk, meta) => { if (meta?.decoderConfig?.description && !avcDescription) avcDescription = meta.decoderConfig.description; const bytes = new Uint8Array(chunk.byteLength); chunk.copyTo(bytes); encodedVideo.push({ bytes, isKey: chunk.type === 'key' }); },
                error: err => { encodeError = err; }
            });
            vEnc.configure(chosenVideoConfig);
            exportCanvas.width = preset.width; exportCanvas.height = preset.height;
            const frameDurationUs = Math.round(1_000_000 / STORY.fps);
            for (let f = 0; f < totalFrames && !encodeError; f++) {
                while (vEnc.encodeQueueSize > 8) await new Promise(r => setTimeout(r, 4));
                renderCompositeFrame(exportCtx, preset.width, preset.height, f / STORY.fps, null);
                const vf = new VideoFrame(exportCanvas, { timestamp: f * frameDurationUs, duration: frameDurationUs });
                vEnc.encode(vf, { keyFrame: f % 30 === 0 }); vf.close();
                if (f % 30 === 0 || f === totalFrames - 1) {
                    $('downloadBtn').textContent = `Encoding MP4 (${qKey.toUpperCase()}): ${Math.min(100, Math.round(((f + 1) / totalFrames) * 100))}%`;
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
            const preset = QUALITY_PRESETS[qKey];
            const totalDur = getTotalVideoDuration();
            exportCanvas.width = preset.width; exportCanvas.height = preset.height;
            ensureAudio();
            const dest = audioCtx.createMediaStreamDestination();
            const offlineBuf = await renderFullOfflineAudioBuffer(44100);
            const audioSrc = audioCtx.createBufferSource(); audioSrc.buffer = offlineBuf; audioSrc.connect(dest);
            const videoStream = exportCanvas.captureStream(STORY.fps);
            const combined = new MediaStream([...videoStream.getVideoTracks(), ...dest.stream.getAudioTracks()]);
            const chosenMime = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm'].find(m => MediaRecorder.isTypeSupported(m)) || 'video/webm';
            recordedExt = 'webm';
            const recorder = new MediaRecorder(combined, { mimeType: chosenMime, videoBitsPerSecond: preset.bitrate, audioBitsPerSecond: 128000 });
            const chunks = []; recorder.ondataavailable = e => { if (e.data && e.data.size > 0) chunks.push(e.data); };
            const stopped = new Promise(r => { recorder.onstop = r; });
            renderCompositeFrame(exportCtx, preset.width, preset.height, 0, null);
            recorder.start(500); audioSrc.start(0);
            const t0 = performance.now();
            await new Promise(resolve => {
                function step(now) {
                    const el = (now - t0) / 1000, clamped = Math.min(totalDur, el);
                    renderCompositeFrame(exportCtx, preset.width, preset.height, clamped, null);
                    $('downloadBtn').textContent = `Recording WebM: ${Math.round((clamped / totalDur) * 100)}%`;
                    if (el >= totalDur) resolve(); else requestAnimationFrame(step);
                }
                requestAnimationFrame(step);
            });
            await new Promise(r => setTimeout(r, 200));
            try { audioSrc.stop(); } catch (e) {}
            recorder.stop(); await stopped; videoStream.getTracks().forEach(t => t.stop());
            return new Blob(chunks, { type: chosenMime });
        }

        async function exportStoryVideo(qKey) {
            if (isExporting) return null;
            isExporting = true;
            $('q1080Btn').disabled = $('q4kBtn').disabled = $('replayBtn').disabled = $('downloadBtn').disabled = true;
            $('validationNote').textContent = '';
            stopLoadedBufferPlayback();
            if ('speechSynthesis' in window) window.speechSynthesis.cancel();
            try {
                let blob = await exportWithWebCodecsMP4(qKey);
                let engineName = 'Standard H.264+AAC MP4';
                if (!blob) { engineName = 'WebM Fallback'; blob = await exportWithMediaRecorderFallback(qKey); }
                if (!blob || blob.size < 15_000) throw new Error('Generated file is empty.');
                $('validationNote').textContent = `✓ Ready (${engineName}): ${(blob.size / 1048576).toFixed(1)} MB`;
                cachedBlob = blob; cachedQuality = qKey;
                return blob;
            } catch (err) {
                $('validationNote').textContent = `Export Error: ${err.message || 'Encoding failed'}`;
                return null;
            } finally {
                exportCanvas.width = exportCanvas.height = 2; isExporting = false;
                $('q1080Btn').disabled = $('q4kBtn').disabled = $('replayBtn').disabled = $('downloadBtn').disabled = false;
                updateDownloadLabel();
            }
        }

        function saveBlobToDisk(blob, qKey) {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a'); a.style.display = 'none'; a.href = url;
            a.download = `storyclone-${STORY.id}-${getTotalVideoDuration().toFixed(1)}s-${qKey}.${recordedExt}`;
            document.body.appendChild(a); a.click();
            setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 20000);
        }

        function downloadSRTFile() {
            const url = URL.createObjectURL(new Blob([generateSRTString()], { type: 'text/plain;charset=utf-8' }));
            const a = document.createElement('a'); a.href = url; a.download = `storyclone-${STORY.id}.srt`;
            document.body.appendChild(a); a.click();
            setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 10000);
        }

        // Player Loop & Events
        let isPaused = false, isEnded = false, isAlive = true, lastWall = performance.now(), elapsed = 0;
        const liveCue = { triggered: new Set() };

        function setQuality(q) {
            if (isExporting) return;
            selectedQuality = q;
            const totalDur = getTotalVideoDuration();
            $('hudQualityBtn').textContent = q.toUpperCase();
            $('q1080Btn').classList.toggle('active', q === '1080p');
            $('q4kBtn').classList.toggle('active', q === '4k');
            $('endResInfo').textContent = `${Math.round(totalDur * STORY.fps)} Frames • 30 FPS • ${QUALITY_PRESETS[q].width}×${QUALITY_PRESETS[q].height}`;
            updateDownloadLabel();
        }

        function updateDownloadLabel() {
            const lbl = selectedQuality === '4k' ? '4K' : '1080p';
            $('downloadBtn').textContent = (cachedBlob && cachedQuality === selectedQuality) ? `⬇ Save ${lbl} MP4 (${(cachedBlob.size / 1048576).toFixed(1)} MB)` : `⬇ Export & Download ${lbl} MP4`;
        }

        function syncAllDurationLabels() {
            const totalDur = getTotalVideoDuration();
            $('topBadgePill').textContent = `${STORY.handle} • ${totalDur.toFixed(0)}s`;
            $('hdrDurationPill').textContent = `Total: ${totalDur.toFixed(1)}s`;
            $('endBadgeText').textContent = `✓ Full ${totalDur.toFixed(1)}s Story Complete • ${STORY.handle}`;
        }

        function refreshNow() {
            cachedBlob = cachedQuality = null;
            const totalDur = getTotalVideoDuration();
            if (elapsed > totalDur) elapsed = totalDur;
            syncAllDurationLabels(); updateDownloadLabel();
            renderCompositeFrame(previewCtx, PREVIEW_W, PREVIEW_H, elapsed, null);
            updateHUD(); updateInShotPlayheadUI(); highlightCurrentSubtitleRow();
        }

        $('loadAudioHudBtn').onclick = e => { e.stopPropagation(); $('audioFileInput').click(); };
        $('loadAudioTabBtn').onclick = e => { e.stopPropagation(); $('audioFileInput').click(); };
        $('clearAudioBtn').onclick = () => {
            stopLoadedBufferPlayback(); loadedAudioBuffer = null; waveformPeaks = null;
            $('loadAudioHudBtn').textContent = '📂 Voice'; $('loadAudioHudBtn').classList.remove('loaded');
            $('audioSourceStatus').textContent = 'Active: Soft Flute & Piano Music + Built-in TTS';
            renderInShotTimeline(); refreshNow();
        };
        $('audioFileInput').onchange = e => { if (e.target.files?.[0]) loadAudioOrVideoFile(e.target.files[0]); e.target.value = ''; };
        adCard.addEventListener('dragover', e => { e.preventDefault(); adCard.classList.add('drag-over'); });
        adCard.addEventListener('dragleave', () => adCard.classList.remove('drag-over'));
        adCard.addEventListener('drop', e => { e.preventDefault(); adCard.classList.remove('drag-over'); if (e.dataTransfer?.files?.[0]) loadAudioOrVideoFile(e.dataTransfer.files[0]); });

        $('studioToggleBtn').onclick = e => { e.stopPropagation(); toggleSettingsPanel(); };
        $('drawerCloseBtn').onclick = e => { e.stopPropagation(); toggleSettingsPanel(false); };

        $('toolSplitBtn').onclick = () => {
            const info = getClipAtVideoTime(elapsed), c = info.clip; if (!c) return;
            const pDur = getClipPlayDuration(c); if (info.offsetInPlay <= 0.25 || pDur - info.offsetInPlay <= 0.25) return;
            const spd = c.speed || 1.0, leftSrcDur = roundTenth(info.offsetInPlay * spd), rightSrcDur = roundTenth(c.srcDuration - leftSrcDur);
            if (leftSrcDur < 0.2 || rightSrcDur < 0.2) return;
            const rightClip = { ...c, uid: nextUid('c'), title: `${c.title} (Part 2)`, srcStart: roundTenth(c.srcStart + leftSrcDur), srcDuration: rightSrcDur };
            c.srcDuration = leftSrcDur;
            STORY.clips.splice(info.index + 1, 0, rightClip);
            studioState.selectedClipUid = rightClip.uid;
            syncSelectedClipInspector(); renderInShotTimeline(); refreshNow();
        };
        $('toolDupBtn').onclick = () => {
            const sel = getSelectedClip(); if (!sel) return;
            const idx = STORY.clips.findIndex(c => c.uid === sel.uid);
            const copy = { ...sel, uid: nextUid('c'), title: `${sel.title} (Copy)` };
            STORY.clips.splice(idx + 1, 0, copy); studioState.selectedClipUid = copy.uid;
            syncSelectedClipInspector(); renderInShotTimeline(); refreshNow();
        };
        $('toolMoveLeftBtn').onclick = () => {
            const idx = STORY.clips.findIndex(c => c.uid === studioState.selectedClipUid);
            if (idx > 0) { [STORY.clips[idx - 1], STORY.clips[idx]] = [STORY.clips[idx], STORY.clips[idx - 1]]; renderInShotTimeline(); refreshNow(); }
        };
        $('toolMoveRightBtn').onclick = () => {
            const idx = STORY.clips.findIndex(c => c.uid === studioState.selectedClipUid);
            if (idx >= 0 && idx < STORY.clips.length - 1) { [STORY.clips[idx + 1], STORY.clips[idx]] = [STORY.clips[idx], STORY.clips[idx + 1]]; renderInShotTimeline(); refreshNow(); }
        };
        $('toolDeleteBtn').onclick = () => {
            if (STORY.clips.length <= 1) return;
            const idx = STORY.clips.findIndex(c => c.uid === studioState.selectedClipUid);
            if (idx >= 0) {
                STORY.clips.splice(idx, 1); studioState.selectedClipUid = STORY.clips[Math.min(idx, STORY.clips.length - 1)].uid;
                syncSelectedClipInspector(); renderInShotTimeline(); refreshNow();
            }
        };

        const applySpeedToSelectedClip = newSpd => {
            const clip = getSelectedClip(); if (!clip) return;
            clip.speed = Math.max(0.5, Math.min(2.0, Math.round(newSpd * 100) / 100));
            syncSelectedClipInspector(); renderInShotTimeline(); refreshNow();
        };
        $('clipSpeedRange').oninput = e => applySpeedToSelectedClip(parseFloat(e.target.value));
        $('clipSpeedPresets').addEventListener('click', e => { const b = e.target.closest('.spd-pill'); if (b) applySpeedToSelectedClip(parseFloat(b.dataset.spd)); });
        $('clipEnvSel').onchange = e => { const c = getSelectedClip(); if (c) { c.env = e.target.value; c.color = ENV_TEMPLATES[c.env]?.color || '#1e3a8a'; renderInShotTimeline(); refreshNow(); } };
        $('clipPropSel').onchange = e => { const c = getSelectedClip(); if (c) { c.showProp = e.target.value; refreshNow(); } };
        $('applySpeedAllBtn').onclick = () => { const spd = getSelectedClip()?.speed || 1.0; STORY.clips.forEach(c => { c.speed = spd; }); syncSelectedClipInspector(); renderInShotTimeline(); refreshNow(); };
        $('addClipBtn').onclick = () => {
            const env = $('addSceneTypeSel').value, tpl = ENV_TEMPLATES[env] || ENV_TEMPLATES.villageNight;
            const newClip = { uid: nextUid('c'), env, title: tpl.label, color: tpl.color, srcStart: 0.0, srcDuration: tpl.defaultDur, speed: 1.0, zoom: 1.0, poseA: 'holdLamp', emotionA: 'happy', poseB: 'blessHands', emotionB: 'happy', showProp: 'lamp' };
            const selIdx = STORY.clips.findIndex(c => c.uid === studioState.selectedClipUid);
            STORY.clips.splice(selIdx >= 0 ? selIdx + 1 : STORY.clips.length, 0, newClip);
            studioState.selectedClipUid = newClip.uid; syncSelectedClipInspector(); renderInShotTimeline(); refreshNow();
        };

        $('audioVolRange').oninput = e => { studioState.audioVolume = +e.target.value; $('volValLbl').textContent = `${studioState.audioVolume}%`; updateLiveAudioGain(); cachedBlob = cachedQuality = null; updateDownloadLabel(); };
        const setAudioOffset = val => {
            studioState.audioOffset = Math.max(-5.0, Math.min(5.0, Math.round(val * 10) / 10));
            $('audOffsetRange').value = studioState.audioOffset; $('audOffsetLbl').textContent = `${studioState.audioOffset > 0 ? '+' : ''}${studioState.audioOffset.toFixed(1)}s`;
            if (loadedAudioBuffer && !isPaused && !isEnded) playLoadedBufferFrom(elapsed);
            renderInShotTimeline(); cachedBlob = cachedQuality = null; updateDownloadLabel();
        };
        $('audOffsetRange').oninput = e => setAudioOffset(parseFloat(e.target.value));
        $('audOffsetMinus').onclick = () => setAudioOffset(studioState.audioOffset - 0.2);
        $('audOffsetPlus').onclick = () => setAudioOffset(studioState.audioOffset + 0.2);
        $('audTrimRange').oninput = e => {
            studioState.audioTrimStart = Math.max(0, Math.min(15.0, parseFloat(e.target.value))); $('audTrimLbl').textContent = `${studioState.audioTrimStart.toFixed(1)}s`;
            if (loadedAudioBuffer && !isPaused && !isEnded) playLoadedBufferFrom(elapsed);
            renderInShotTimeline(); cachedBlob = cachedQuality = null; updateDownloadLabel();
        };
        $('audioEnableChk').onchange = e => { studioState.audioEnabled = e.target.checked; if (!studioState.audioEnabled) stopLoadedBufferPlayback(); else if (!isPaused && !isEnded) playLoadedBufferFrom(elapsed); cachedBlob = cachedQuality = null; updateDownloadLabel(); };
        $('musicEnableChk').onchange = e => { studioState.musicEnabled = e.target.checked; cachedBlob = cachedQuality = null; updateDownloadLabel(); };
        $('sfxEnableChk').onchange = e => { studioState.sfxEnabled = e.target.checked; cachedBlob = cachedQuality = null; updateDownloadLabel(); };

        $('styleSel').onchange = e => { studioState.subtitleStyle = e.target.value; refreshNow(); };
        $('posYRange').oninput = e => { studioState.subtitleYPercent = +e.target.value; $('posValLbl').textContent = `${studioState.subtitleYPercent}%`; refreshNow(); };
        $('fontSizeRange').oninput = e => { studioState.subtitleFontSize = +e.target.value; $('sizeValLbl').textContent = `${studioState.subtitleFontSize}px`; refreshNow(); };
        $('subEnableChk').onchange = e => { studioState.subtitleEnabled = e.target.checked; refreshNow(); };
        $('downloadSrtDrawerBtn').onclick = downloadSRTFile;
        $('downloadSrtEndBtn').onclick = downloadSRTFile;
        $('addLineNowBtn').onclick = () => {
            const totalDur = getTotalVideoDuration(), startT = Math.min(totalDur - 0.5, roundTenth(elapsed)), endT = Math.min(totalDur, roundTenth(startT + 3.0));
            const newBeat = { uid: nextUid('b'), start: startT, end: Math.max(startT + 0.5, endT), hindi: 'नई पंक्ति...', customText: 'नई पंक्ति...' };
            STORY.beats.push(newBeat); STORY.beats.sort((a, b) => a.start - b.start);
            renderSubtitleLinesEditor(); renderInShotTimeline(); refreshNow();
        };

        $('hudQualityBtn').onclick = e => { e.stopPropagation(); setQuality(selectedQuality === '1080p' ? '4k' : '1080p'); };
        $('q1080Btn').onclick = () => setQuality('1080p');
        $('q4kBtn').onclick = () => setQuality('4k');
        $('muteBtn').onclick = e => {
            e.stopPropagation(); isMuted = !isMuted; ensureAudio(); updateLiveAudioGain();
            $('muteBtn').textContent = isMuted ? '🔇' : '🔊';
            if (!isMuted && loadedAudioBuffer && !isPaused && !isEnded) playLoadedBufferFrom(elapsed);
            else if (isMuted && 'speechSynthesis' in window) window.speechSynthesis.cancel();
        };
        const togglePause = () => {
            if (isEnded || isExporting) return;
            ensureAudio(); isPaused = !isPaused;
            adCard.classList.toggle('is-paused', isPaused); $('pauseBtn').textContent = isPaused ? '▶' : '⏸';
            if (isPaused) { stopLoadedBufferPlayback(); if ('speechSynthesis' in window) window.speechSynthesis.cancel(); }
            else { lastWall = performance.now(); if (loadedAudioBuffer) playLoadedBufferFrom(elapsed); }
        };
        $('pauseBtn').onclick = e => { e.stopPropagation(); togglePause(); };
        previewCanvas.onclick = togglePause;
        $('timelineHit').onclick = e => {
            e.stopPropagation(); if (isExporting) return;
            ensureAudio();
            const totalDur = getTotalVideoDuration(), r = $('timelineHit').getBoundingClientRect();
            elapsed = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * totalDur;
            liveCue.triggered.clear();
            if (loadedAudioBuffer && !isPaused) playLoadedBufferFrom(elapsed);
            renderCompositeFrame(previewCtx, PREVIEW_W, PREVIEW_H, elapsed, liveCue);
            updateHUD(); updateInShotPlayheadUI(); highlightCurrentSubtitleRow();
        };
        const triggerExport = async () => {
            if (isExporting) return;
            isEnded = true; adCard.classList.add('is-ended');
            if (cachedBlob && cachedQuality === selectedQuality) { saveBlobToDisk(cachedBlob, selectedQuality); return; }
            const blob = await exportStoryVideo(selectedQuality);
            if (blob) saveBlobToDisk(blob, selectedQuality);
        };
        $('downloadBtn').onclick = triggerExport;
        $('exportNowStudioBtn').onclick = triggerExport;
        $('replayBtn').onclick = () => {
            if (isExporting) return;
            ensureAudio(); isEnded = isPaused = false; elapsed = 0; liveCue.triggered.clear();
            adCard.classList.remove('is-ended', 'is-paused'); $('pauseBtn').textContent = '⏸'; lastWall = performance.now();
            if (loadedAudioBuffer) playLoadedBufferFrom(0);
        };
        const closeStudio = () => {
            isAlive = false; stopLoadedBufferPlayback();
            if ('speechSynthesis' in window) window.speechSynthesis.cancel();
            if (audioCtx && audioCtx.state !== 'closed') audioCtx.close().catch(() => {});
            host.remove();
        };
        $('closeBtn').onclick = closeStudio;
        $('hudCloseBtn').onclick = e => { e.stopPropagation(); closeStudio(); };

        function updateHUD() {
            const totalDur = getTotalVideoDuration(), cl = Math.min(elapsed, totalDur);
            $('timerPill').textContent = `${formatClock(cl)} / ${formatClock(totalDur)}`;
            $('progressFill').style.width = `${(cl / totalDur) * 100}%`;
        }

        function animate(now) {
            if (!isAlive) return;
            const totalDur = getTotalVideoDuration();
            if (!isPaused && !isEnded && !isExporting) {
                elapsed += Math.min(0.1, (now - lastWall) / 1000);
                lastWall = now;
                if (elapsed >= totalDur) {
                    elapsed = totalDur;
                    renderCompositeFrame(previewCtx, PREVIEW_W, PREVIEW_H, elapsed, liveCue);
                    updateHUD(); updateInShotPlayheadUI();
                    isEnded = true; stopLoadedBufferPlayback(); adCard.classList.add('is-ended');
                } else {
                    renderCompositeFrame(previewCtx, PREVIEW_W, PREVIEW_H, elapsed, liveCue);
                    updateHUD();
                    if (studioDrawer.classList.contains('is-open')) {
                        updateInShotPlayheadUI();
                        if (studioState.activeTab === 'subtitles') highlightCurrentSubtitleRow();
                    }
                }
            } else {
                lastWall = now;
            }
            requestAnimationFrame(animate);
        }

        syncAllDurationLabels();
        setQuality('1080p');
        renderCompositeFrame(previewCtx, PREVIEW_W, PREVIEW_H, 0, liveCue);
        toggleSettingsPanel(true);

        if (autoAudioUrl) {
            $('audioSourceStatus').textContent = '⏳ Loading extracted project audio...';
            fetch(autoAudioUrl)
                .then(r => r.arrayBuffer())
                .then(buf => loadAudioBytes(buf, 'Extracted Audio'))
                .catch(err => { $('audioSourceStatus').textContent = `Audio auto-load note: ${err.message}`; });
        }

        requestAnimationFrame(animate);
    }

    window.launchClonerStudio = mountStoryStudio;
    if (window.__PRELOADED_STORY_DATA__ && !window.__STUDIO_MANUAL_MOUNT__) {
        mountStoryStudio(window.__PRELOADED_STORY_DATA__, null);
    }
})();
