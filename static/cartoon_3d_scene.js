/**
 * Unified 3D Cartoon Scene Orchestrator
 * Combines CharacterRegistry, Skeletal Animation, 3D Environments, Cinematic Camera,
 * and WebGL2 PBR Renderer into a single `render3DCartoonScene(ctx, sceneCfg, lt, state)` call.
 */
(function (root, factory) {
  'use strict';
  const api = factory(
    (typeof module === 'object' && module.exports) ? require('./cartoon_3d_engine.js') : (root && root.Cartoon3DEngine),
    (typeof module === 'object' && module.exports) ? require('./cartoon_3d_characters.js') : (root && root.Cartoon3DCharacters),
    (typeof module === 'object' && module.exports) ? require('./cartoon_3d_environments.js') : (root && root.Cartoon3DEnvironments),
    (typeof module === 'object' && module.exports) ? require('./cartoon_3d_camera.js') : (root && root.Cartoon3DCamera)
  );
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.Cartoon3DScene = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Engine, Chars, Envs, Cam) {
  'use strict';

  const Math3D = Engine.Math3D;

  function render3DCartoonScene(targetCanvasOrCtx, sceneCfg = {}, lt = 0, state = {}) {
    const renderer = Engine.getSharedRenderer();
    if (!renderer) return;

    let destW = Number(sceneCfg.destWidth) || Number(state.destWidth) || 360;
    let destH = Number(sceneCfg.destHeight) || Number(state.destHeight) || 640;
    if (targetCanvasOrCtx && targetCanvasOrCtx.canvas) {
      destW = targetCanvasOrCtx.canvas.width || destW;
      destH = targetCanvasOrCtx.canvas.height || destH;
    } else if (targetCanvasOrCtx && targetCanvasOrCtx.width) {
      destW = targetCanvasOrCtx.width;
      destH = targetCanvasOrCtx.height;
    }

    const renderW = Number(sceneCfg.width) || Math.max(480, Math.min(3840, destW));
    const renderH = Number(sceneCfg.height) || Math.max(480, Math.min(3840, destH));
    const aspectRatio = sceneCfg.aspectRatio || state.aspectRatio || (renderW > renderH ? '16:9' : (renderW === renderH ? '1:1' : '9:16'));
    const clipDur = Math.max(0.25, Number(sceneCfg.duration) || Number(sceneCfg.clipSrcDur) || 4.0);
    const u = Math3D.clamp(lt / clipDur, 0, 1);

    const drawList = [];
    const fxList = [];

    // 1. Resolve & Lock Character Identities + Animate Positions
    const charCatalog = (state && state.characters) || sceneCfg.characters || {};
    const rawActors = Array.isArray(sceneCfg.actors) && sceneCfg.actors.length
      ? sceneCfg.actors
      : [{ id: 'arjun_3d', pos: [-0.4, 0, 0.3], yaw: 0.25, pose: 'runWithTray', emotion: 'scared', prop: 'chaiTray' }];

    const resolvedActors = [];
    for (let i = 0; i < rawActors.length; i++) {
      const a = rawActors[i] || {};
      const cid = (i === 0 && state && state.overrideCharacter) ? state.overrideCharacter : (a.id || `char${i + 1}`);
      const baseDef = a.charDef || charCatalog[cid] || (cid === 'uncle_3d' ? Chars.DEFAULT_UNCLE : Chars.DEFAULT_HERO_BOY);
      const asset = Chars.CharacterRegistry.getOrCreate({ ...baseDef, id: cid }, cid);

      const startPos = Array.isArray(a.startPos) ? a.startPos : (Array.isArray(a.pos) ? a.pos : [i === 0 ? -0.35 : 0.75, 0, i === 0 ? 0.45 : -1.2]);
      const endPos = Array.isArray(a.endPos) ? a.endPos : startPos;
      const curPos = [
        Math3D.lerp(startPos[0], endPos[0], u),
        Math3D.lerp(startPos[1], endPos[1], u),
        Math3D.lerp(startPos[2], endPos[2], u)
      ];

      const startYaw = a.yaw ?? (i === 0 ? 0.22 : -0.15);
      const endYaw = a.endYaw ?? startYaw;
      const actorOpts = {
        pos: curPos,
        yaw: Math3D.lerp(startYaw, endYaw, u),
        scale: a.scale ?? 1.0,
        pose: a.pose || a.anim || 'idle',
        emotion: a.emotion || 'neutral',
        prop: a.prop || '',
        isSpeaking: Boolean(state && state.isSpeaking && (a.isSpeaker !== false) && (!sceneCfg.speaker || sceneCfg.speaker === cid)),
        mouthOpen: Boolean(state && state.mouthOpen)
      };
      resolvedActors.push(actorOpts);
      Chars.renderCharacter3D(drawList, fxList, asset, actorOpts, lt);
    }

    // 2. Build Genuine 3D Environment + Custom Props
    const envLighting = Envs.buildEnvironment3D(drawList, fxList, renderer, sceneCfg.env || sceneCfg.location || 'railway_station', {
      timeOfDay: sceneCfg.timeOfDay || 'night',
      rain: Boolean(sceneCfg.rain),
      stationHindi: sceneCfg.stationHindi || 'नई दिल्ली',
      stationEng: sceneCfg.stationEng || 'NEW DELHI',
      includeCrowd: sceneCfg.includeCrowd !== false,
      props: Array.isArray(sceneCfg.props) ? sceneCfg.props : []
    }, lt);

    // 3. Compute Cinematic 3D Camera
    const camera = Cam.computeCamera3D({
      cameraAngle: sceneCfg.cameraAngle || 'auto',
      cameraMove: sceneCfg.cameraMove || 'dollyIn',
      zoom: sceneCfg.zoom || 1.0,
      handheld: Boolean(sceneCfg.handheld),
      isOpening: Boolean(sceneCfg.isOpening),
      sceneIndex: sceneCfg.sceneIndex || 1
    }, resolvedActors, lt, clipDur, aspectRatio);

    // 4. Render WebGL2 PBR + Shadows + Rim + FX directly into target canvas
    renderer.renderFrame(targetCanvasOrCtx, {
      width: renderW,
      height: renderH,
      destWidth: destW,
      destHeight: destH,
      camera,
      lighting: { ...envLighting, ...(sceneCfg.lighting || {}) },
      drawList,
      fxList
    });
  }

  return { render3DCartoonScene };
});
