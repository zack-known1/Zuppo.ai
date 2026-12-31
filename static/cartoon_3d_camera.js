/**
 * Cinematic 3D Camera Controller
 * Supports Wide Establishing, Close-Up, Medium, Over-The-Shoulder, Tracking, Follow,
 * Dolly In/Out, Pan & Tilt, Zoom, Orbit, Handheld Shake, and Story-Aware Shot Selection.
 */
(function (root, factory) {
  'use strict';
  const api = factory(
    (typeof module === 'object' && module.exports) ? require('./cartoon_3d_engine.js') : (root && root.Cartoon3DEngine)
  );
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.Cartoon3DCamera = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Engine) {
  'use strict';

  const Math3D = Engine.Math3D;

  function autoSelectCameraShot(sceneSpec = {}, actors = []) {
    if (sceneSpec.cameraAngle && sceneSpec.cameraAngle !== 'auto') {
      return {
        shotType: sceneSpec.cameraAngle,
        moveType: sceneSpec.cameraMove || 'dollyIn'
      };
    }
    const lead = actors[0] || {};
    const em = String(lead.emotion || '').toLowerCase();
    const pose = String(lead.pose || lead.anim || '').toLowerCase();
    if (em === 'scared' || em === 'crying' || em === 'surprised') {
      return { shotType: 'closeup', moveType: sceneSpec.cameraMove || 'dollyIn' };
    }
    if (/run|chase|holdtray|runwithtray/.test(pose)) {
      return { shotType: 'tracking', moveType: sceneSpec.cameraMove || 'follow' };
    }
    if (sceneSpec.isOpening || sceneSpec.sceneIndex === 1) {
      return { shotType: 'wide', moveType: sceneSpec.cameraMove || 'dollyIn' };
    }
    return { shotType: 'medium', moveType: sceneSpec.cameraMove || 'pan' };
  }

  function computeCamera3D(sceneSpec = {}, actors = [], lt = 0, clipDur = 4.0, aspectRatio = '9:16') {
    const u = Math3D.clamp(lt / Math.max(0.25, clipDur), 0, 1);
    const eu = Math3D.easeInOut(u);
    const { shotType, moveType } = autoSelectCameraShot(sceneSpec, actors);

    const lead = actors[0] || { pos: [0, 0, 0], yaw: 0 };
    const lx = (lead.pos && lead.pos[0]) || 0;
    const ly = (lead.pos && lead.pos[1]) || 0;
    const lz = (lead.pos && lead.pos[2]) || 0;
    const isWideFormat = aspectRatio === '16:9';

    let eye = [lx, ly + 1.45, lz + (isWideFormat ? 4.2 : 4.8)];
    let target = [lx, ly + 1.05, lz];
    let fovDeg = isWideFormat ? 44 : 42;

    if (shotType === 'wide' || shotType === 'establishing') {
      eye = [lx + 0.4, ly + 2.05, lz + (isWideFormat ? 6.2 : 7.0)];
      target = [lx, ly + 1.05, lz - 1.2];
      fovDeg = 46;
    } else if (shotType === 'closeup') {
      eye = [lx + 0.18, ly + 1.28, lz + (isWideFormat ? 2.1 : 2.35)];
      target = [lx, ly + 1.18, lz];
      fovDeg = 34;
    } else if (shotType === 'overShoulder') {
      eye = [lx - 0.85, ly + 1.42, lz + 1.75];
      target = [lx + 0.45, ly + 1.12, lz - 1.1];
      fovDeg = 38;
    } else if (shotType === 'tracking' || shotType === 'follow') {
      // Dynamic low-angle action tracking shot matching reference running perspective
      eye = [lx - 0.35, ly + 0.92, lz + (isWideFormat ? 3.15 : 3.55)];
      target = [lx + 0.15, ly + 0.96, lz - 0.6];
      fovDeg = 45;
    } else {
      // Medium shot
      eye = [lx + 0.15, ly + 1.32, lz + (isWideFormat ? 3.6 : 4.2)];
      target = [lx, ly + 1.02, lz];
      fovDeg = 40;
    }

    // Apply cinematic camera movement
    const mv = String(moveType || '').toLowerCase();
    if (mv === 'dollyin' || mv === 'zoomin') {
      eye[0] = Math3D.lerp(eye[0], target[0] + 0.1, eu * 0.25);
      eye[2] -= eu * 0.75;
      fovDeg -= eu * 3.5;
    } else if (mv === 'dollyout' || mv === 'zoomout') {
      eye[2] += eu * 0.95;
      fovDeg += eu * 3.0;
    } else if (mv === 'pan' || mv === 'panright') {
      const p = (eu - 0.5) * 0.8;
      eye[0] += p;
      target[0] += p * 0.55;
    } else if (mv === 'tilt') {
      target[1] += (eu - 0.5) * 0.45;
    } else if (mv === 'orbit') {
      const ang = (eu - 0.5) * 0.65;
      const dx = eye[0] - target[0], dz = eye[2] - target[2];
      const rad = Math.hypot(dx, dz) || 3.5;
      eye[0] = target[0] + Math.sin(ang) * rad;
      eye[2] = target[2] + Math.cos(ang) * rad;
    } else if (mv === 'follow' || mv === 'tracking') {
      eye[1] += Math.sin(lt * 10.0) * 0.025;
      eye[0] += Math.sin(lt * 4.2) * 0.06;
    }

    if (sceneSpec.handheld || /run|chase|scared|panic/.test(String(lead.pose || '').toLowerCase())) {
      eye[0] += Math.sin(lt * 13.0) * 0.018;
      eye[1] += Math.cos(lt * 17.0) * 0.015;
    }

    const zoomVal = Number(sceneSpec.zoom) || 1.0;
    if (zoomVal > 1.0) {
      fovDeg = fovDeg / Math3D.clamp(zoomVal, 1.0, 1.6);
    }

    return {
      eye,
      target,
      fovDeg: Math3D.clamp(fovDeg, 22, 65),
      shadowFocus: [target[0], 0.6, target[2]]
    };
  }

  return {
    autoSelectCameraShot,
    computeCamera3D
  };
});
