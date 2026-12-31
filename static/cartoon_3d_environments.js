/**
 * Modular 3D Cartoon Environment Generator
 * Builds true 3D geometry, PBR textures, practical point lights, cast shadows,
 * background props, and environmental animations for 16+ story locations.
 */
(function (root, factory) {
  'use strict';
  const api = factory(
    (typeof module === 'object' && module.exports) ? require('./cartoon_3d_engine.js') : (root && root.Cartoon3DEngine),
    (typeof module === 'object' && module.exports) ? require('./cartoon_3d_characters.js') : (root && root.Cartoon3DCharacters)
  );
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.Cartoon3DEnvironments = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Engine, Chars) {
  'use strict';

  const Math3D = Engine.Math3D;

  function emit(drawList, mesh, pos, rot, scale, color, opts = {}) {
    drawList.push({
      mesh,
      model: Math3D.mat4TRS(pos, rot[0] || 0, rot[1] || 0, rot[2] || 0, scale),
      color,
      tex: opts.tex || null,
      roughness: opts.roughness ?? 0.65,
      metallic: opts.metallic ?? 0.0,
      emissive: opts.emissive || [0, 0, 0],
      subsurface: opts.subsurface ?? 0.08,
      rimColor: opts.rimColor || [0.45, 0.72, 1.0],
      rimStrength: opts.rimStrength ?? 0.16,
      castShadow: opts.castShadow !== false
    });
  }

  function addTree3D(drawList, x, z, scale = 1.0, sway = 0) {
    const trunk = [0.42, 0.25, 0.12];
    const leafA = [0.16, 0.56, 0.20];
    const leafB = [0.22, 0.66, 0.26];
    emit(drawList, 'cylinder', [x, 0.9 * scale, z], [0, 0, sway * 0.03], [0.22 * scale, 1.8 * scale, 0.22 * scale], trunk, { tex: 'wood', roughness: 0.85 });
    emit(drawList, 'sphere', [x + sway * 0.04, 2.15 * scale, z], [0, 0, 0], [1.45 * scale, 1.25 * scale, 1.45 * scale], leafA, { roughness: 0.82, subsurface: 0.2 });
    emit(drawList, 'sphere', [x - 0.5 * scale + sway * 0.04, 1.85 * scale, z + 0.25 * scale], [0, 0, 0], [1.05 * scale, 0.95 * scale, 1.05 * scale], leafB, { roughness: 0.82, subsurface: 0.2 });
    emit(drawList, 'sphere', [x + 0.52 * scale + sway * 0.04, 1.90 * scale, z - 0.2 * scale], [0, 0, 0], [1.02 * scale, 0.92 * scale, 1.02 * scale], leafB, { roughness: 0.82, subsurface: 0.2 });
  }

  function addRainFX(renderer, fxList, t, count = 48) {
    if (!renderer || !renderer.rainSeeds) return;
    const n = Math.min(count, renderer.rainSeeds.length);
    for (let i = 0; i < n; i++) {
      const rd = renderer.rainSeeds[i];
      const fall = (rd.ySeed + t * rd.speed) % 1.0;
      const ry = 4.6 - fall * 4.8;
      const rx = rd.x - fall * 0.45;
      const m = Math3D.mat4TRS([rx, ry, rd.z], 0, 0, 0.12, [0.016, rd.len, 1]);
      fxList.push({ tex: 'white', mode: 2.0, tint: [0.78, 0.88, 0.98, 0.28], model: m });
    }
  }

  function addGlowHalo(fxList, pos, size, rgba) {
    fxList.push({
      tex: 'white',
      mode: 1.0,
      tint: rgba,
      model: Math3D.mat4TRS(pos, 0, 0, 0, [size, size, 1])
    });
  }

  function addSkyDome3D(drawList, timeOfDay = 'night', t = 0) {
    const tex = timeOfDay === 'day' ? 'skyDay' : (timeOfDay === 'sunset' ? 'skySunset' : 'skyNight');
    const emiss = timeOfDay === 'day' ? [0.68, 0.85, 0.98] : (timeOfDay === 'sunset' ? [0.85, 0.45, 0.28] : [0.22, 0.34, 0.62]);
    emit(drawList, 'skyDome', [0, 0, 0], [0, 0, 0], [1, 1, 1], [1, 1, 1], { tex, emissive: emiss, roughness: 1.0, rimStrength: 0.0, castShadow: false });
    if (timeOfDay === 'day') {
      emit(drawList, 'sphere', [8, 12, -22], [0, 0, 0], [2.4, 2.4, 2.4], [1.0, 0.94, 0.68], { emissive: [1.0, 0.92, 0.55], castShadow: false });
      [[-7 + Math.sin(t * 0.15) * 0.8, 9.5, -18], [5 + Math.cos(t * 0.12) * 0.7, 10.5, -20]].forEach(([cx, cy, cz]) => {
        emit(drawList, 'sphere', [cx, cy, cz], [0, 0, 0], [2.8, 1.3, 1.4], [0.98, 0.99, 1.0], { emissive: [0.5, 0.55, 0.62], castShadow: false });
        emit(drawList, 'sphere', [cx + 1.1, cy - 0.2, cz], [0, 0, 0], [1.9, 1.0, 1.2], [0.98, 0.99, 1.0], { emissive: [0.5, 0.55, 0.62], castShadow: false });
      });
    } else if (timeOfDay === 'night') {
      emit(drawList, 'sphere', [-7.5, 11.5, -22], [0, 0, 0], [1.9, 1.9, 1.9], [0.94, 0.96, 1.0], { emissive: [0.90, 0.94, 1.0], castShadow: false });
    }
  }

  function addWorldProp3D(drawList, fxList, p, t = 0) {
    if (!p) return;
    const type = typeof p === 'string' ? p.toLowerCase() : String(p.type || p.name || '').toLowerCase();
    const pos = Array.isArray(p.pos) ? p.pos : [Number(p.x) || 0, Number(p.y) || 0, Number(p.z) || -1.5];
    const yaw = Number(p.yaw) || 0;
    const sc = Number(p.scale) || 1.0;

    if (type.includes('bench')) {
      emit(drawList, 'box', [pos[0], pos[1] + 0.44 * sc, pos[2]], [0, yaw, 0], [1.5 * sc, 0.10 * sc, 0.48 * sc], [0.56, 0.32, 0.14], { tex: 'wood' });
      emit(drawList, 'box', [pos[0], pos[1] + 0.22 * sc, pos[2]], [0, yaw, 0], [1.3 * sc, 0.44 * sc, 0.38 * sc], [0.20, 0.24, 0.30], { metallic: 0.4 });
    } else if (type.includes('crate') || type.includes('box')) {
      emit(drawList, 'box', [pos[0], pos[1] + 0.35 * sc, pos[2]], [0, yaw, 0], [0.7 * sc, 0.7 * sc, 0.7 * sc], [0.62, 0.40, 0.20], { tex: 'wood' });
    } else if (type.includes('trash') || type.includes('bin') || type.includes('barrel')) {
      emit(drawList, 'cylinder', [pos[0], pos[1] + 0.45 * sc, pos[2]], [0, 0, 0], [0.46 * sc, 0.90 * sc, 0.46 * sc], [0.28, 0.36, 0.44], { metallic: 0.5, roughness: 0.45 });
    } else if (type.includes('lamp') || type.includes('streetlight')) {
      emit(drawList, 'cylinder', [pos[0], pos[1] + 1.8 * sc, pos[2]], [0, 0, 0], [0.10 * sc, 3.6 * sc, 0.10 * sc], [0.18, 0.22, 0.28], { metallic: 0.6 });
      emit(drawList, 'sphere', [pos[0], pos[1] + 3.6 * sc, pos[2]], [0, 0, 0], [0.34 * sc, 0.28 * sc, 0.34 * sc], [1.0, 0.90, 0.58], { emissive: [1.0, 0.85, 0.45] });
      addGlowHalo(fxList, [pos[0], pos[1] + 3.6 * sc, pos[2]], 1.4 * sc, [1.0, 0.88, 0.55, 0.36]);
    } else if (type.includes('neon')) {
      const nCol = p.color ? Math3D.hexToRgb01(p.color) : [0.14, 0.88, 0.96];
      emit(drawList, 'box', [pos[0], pos[1] + 1.8 * sc, pos[2]], [0, yaw, 0], [1.4 * sc, 0.46 * sc, 0.12 * sc], nCol, { emissive: nCol, roughness: 0.2 });
      addGlowHalo(fxList, [pos[0], pos[1] + 1.8 * sc, pos[2] + 0.1], 1.7 * sc, [nCol[0], nCol[1], nCol[2], 0.35]);
    } else if (type.includes('car') || type.includes('auto')) {
      const cCol = type.includes('auto') ? [0.12, 0.68, 0.30] : [0.85, 0.18, 0.18];
      emit(drawList, 'box', [pos[0], pos[1] + 0.55 * sc, pos[2]], [0, yaw, 0], [1.9 * sc, 0.68 * sc, 1.05 * sc], cCol, { roughness: 0.32, metallic: 0.3 });
      emit(drawList, 'box', [pos[0], pos[1] + 1.05 * sc, pos[2]], [0, yaw, 0], [1.1 * sc, 0.52 * sc, 0.92 * sc], [0.75, 0.88, 0.98], { roughness: 0.2 });
    } else if (type.includes('tree')) {
      addTree3D(drawList, pos[0], pos[2], sc, Math.sin(t * 1.4));
    } else if (type.includes('table') || type.includes('desk')) {
      emit(drawList, 'box', [pos[0], pos[1] + 0.42 * sc, pos[2]], [0, yaw, 0], [1.4 * sc, 0.82 * sc, 0.78 * sc], [0.56, 0.32, 0.14], { tex: 'wood' });
    } else if (type.includes('fire') || type.includes('campfire')) {
      emit(drawList, 'cone', [pos[0], pos[1] + 0.26 * sc, pos[2]], [0, 0, 0], [0.35 * sc, 0.52 * sc, 0.35 * sc], [1.0, 0.55, 0.12], { emissive: [1.0, 0.48, 0.10] });
      addGlowHalo(fxList, [pos[0], pos[1] + 0.35 * sc, pos[2]], 1.2 * sc, [1.0, 0.62, 0.18, 0.45]);
    }
  }

  function normalizeEnvName(rawEnv = '') {
    const e = String(rawEnv || '').toLowerCase();
    if (/moving_train|train_door|train_ride|running_train/.test(e)) return 'moving_train';
    if (/railway|station|platform|train|metro/.test(e)) return 'railway_station';
    if (/alley|gali|lane/.test(e)) return 'alley';
    if (/neon|cyber/.test(e)) return 'neon_city';
    if (/tea|chai|tapri|cafe|restaurant|dhaba|hotel/.test(e)) return e.includes('restaurant') || e.includes('cafe') ? 'restaurant' : 'tea_stall';
    if (/school|class|college/.test(e)) return 'school';
    if (/mall|shopping|store/.test(e)) return 'shopping_mall';
    if (/hospital|clinic|doctor/.test(e)) return 'hospital';
    if (/office|desk|boss|corporate/.test(e)) return 'office';
    if (/house|home|room|kitchen|bedroom|living|indoor/.test(e)) return 'house';
    if (/haveli|courtyard/.test(e)) return 'haveli_courtyard';
    if (/forest|jungle|woods/.test(e)) return 'forest';
    if (/mountain|hill|snow/.test(e)) return 'mountains';
    if (/park|garden/.test(e)) return 'park';
    if (/village|gaon|hut/.test(e)) return 'village';
    if (/city|building|downtown/.test(e)) return 'city';
    if (/street|road|market|bazaar/.test(e)) return 'street';
    return 'railway_station';
  }

  // =========================================================================
  // ENVIRONMENT BUILDERS
  // =========================================================================
  function buildRailwayStation(drawList, fxList, renderer, opts, t) {
    const isMoving = opts.env === 'moving_train';
    const isNight = opts.timeOfDay !== 'day';
    addSkyDome3D(drawList, isNight ? 'night' : 'day', t);
    const trainSpeed = isMoving ? 8.5 : 0.0;
    const trainShift = isMoving ? ((t * trainSpeed) % 10.0) : 0.0;
    const lampScroll = isMoving ? ((t * 6.5) % 8.0) : 0.0;

    // Platform floor (wet reflective stone tiles + yellow safety edge strip)
    emit(drawList, 'planeTiled', [0, 0, 0], [0, 0, 0], [16, 1, 24], [0.72, 0.76, 0.84], { tex: 'stationTile', roughness: 0.24, metallic: 0.12, castShadow: false });
    emit(drawList, 'box', [-2.25, 0.015, 0], [0, 0, 0], [0.22, 0.03, 24], [0.96, 0.78, 0.10], { roughness: 0.45, castShadow: false });
    // Track ballast & steel rails on left side (x < -2.4)
    emit(drawList, 'box', [-4.2, -0.35, 0], [0, 0, 0], [3.6, 0.12, 24], [0.16, 0.18, 0.22], { roughness: 0.9, castShadow: false });
    emit(drawList, 'box', [-2.9, -0.24, 0], [0, 0, 0], [0.08, 0.08, 24], [0.55, 0.58, 0.65], { metallic: 0.8, roughness: 0.3 });
    emit(drawList, 'box', [-4.1, -0.24, 0], [0, 0, 0], [0.08, 0.08, 24], [0.55, 0.58, 0.65], { metallic: 0.8, roughness: 0.3 });

    // Indian Railways Blue-and-Cream Coaches parked or rushing alongside platform!
    [-8 + trainShift, 0.5 + trainShift, -16.5 + trainShift].forEach((cz, idx) => {
      const wrapZ = ((cz + 16) % 25) - 16;
      const coachTex = idx % 2 === 0 ? 'trainS1' : 'trainCoach';
      // Coach hull
      emit(drawList, 'box', [-3.75, 1.35, wrapZ], [0, 1.5708, 0], [8.2, 2.75, 2.35], [0.95, 0.97, 1.0], { tex: coachTex, roughness: 0.42, metallic: 0.25 });
      // Roof dome
      emit(drawList, 'cylinder', [-3.75, 2.76, wrapZ], [1.5708, 0, 0], [2.32, 8.2, 0.45], [0.22, 0.26, 0.34], { roughness: 0.6 });
      // Warm glowing open doorway with yellow grab rails
      emit(drawList, 'box', [-2.57, 1.25, wrapZ + 2.8], [0, 0, 0], [0.08, 2.1, 1.05], [0.98, 0.82, 0.32], { emissive: [0.85, 0.62, 0.16], roughness: 0.3 });
      emit(drawList, 'cylinder', [-2.52, 1.25, wrapZ + 2.26], [0, 0, 0], [0.04, 1.8, 0.04], [0.98, 0.80, 0.12], { roughness: 0.3, metallic: 0.4 });
      emit(drawList, 'cylinder', [-2.52, 1.25, wrapZ + 3.34], [0, 0, 0], [0.04, 1.8, 0.04], [0.98, 0.80, 0.12], { roughness: 0.3, metallic: 0.4 });
      // Bogie wheels
      [-3.1, -1.9, 1.9, 3.1].forEach(wz => {
        emit(drawList, 'cylinder', [-2.75, -0.05, wrapZ + wz], [0, 0, 1.5708], [0.46, 0.16, 0.46], [0.12, 0.14, 0.18], { metallic: 0.7, roughness: 0.4 });
      });
    });

    // Overhead steel canopy roof + pillars + warm platform lamps
    emit(drawList, 'box', [0.8, 4.15, -2], [0, 0, -0.08], [7.2, 0.16, 22], [0.22, 0.26, 0.33], { roughness: 0.65, metallic: 0.4, castShadow: false });
    [-7 + lampScroll, -1.5 + lampScroll, 4.0 + lampScroll].forEach((lz) => {
      const wz = ((lz + 10) % 16) - 10;
      emit(drawList, 'cylinder', [1.4, 2.05, wz], [0, 0, 0], [0.16, 4.1, 0.16], [0.30, 0.34, 0.40], { metallic: 0.5, roughness: 0.45 });
      emit(drawList, 'box', [0.4, 3.85, wz], [0, 0, 0], [2.4, 0.12, 0.12], [0.25, 0.28, 0.34], { metallic: 0.5 });
      // Hanging warm platform lamp
      emit(drawList, 'box', [-0.3, 3.58, wz], [0, 0, 0], [0.38, 0.14, 0.24], [1.0, 0.90, 0.62], { emissive: [1.0, 0.84, 0.48], roughness: 0.2, castShadow: false });
      addGlowHalo(fxList, [-0.3, 3.52, wz], 1.5, [1.0, 0.86, 0.52, 0.38]);
    });

    // Iconic Yellow Indian Railway Signboard ("नई दिल्ली / NEW DELHI") + Red Digital Clock ("21:45")
    if (!isMoving) {
      const signKey = `sign_${opts.stationHindi || 'नई दिल्ली'}_${opts.stationEng || 'NEW DELHI'}`;
      const signTex = renderer ? renderer.getDynamicTexture(signKey, () => Engine.TextureFactory.stationSignboard(opts.stationHindi || 'नई दिल्ली', opts.stationEng || 'NEW DELHI'), true) : 'signNewDelhi';
      emit(drawList, 'box', [1.55, 2.95, -2.8], [0, -0.18, 0], [1.75, 0.88, 0.12], [1, 1, 1], { tex: signTex, emissive: [0.24, 0.20, 0.04], roughness: 0.35 });
      emit(drawList, 'box', [1.45, 2.15, -2.8], [0, -0.18, 0], [0.85, 0.36, 0.10], [1, 1, 1], { tex: 'clock2145', emissive: [0.55, 0.08, 0.08], roughness: 0.3 });

      // Platform Snack & Water Bottle Stall on the right
      emit(drawList, 'box', [3.2, 1.15, -4.5], [0, -0.4, 0], [1.8, 2.3, 1.1], [1, 1, 1], { tex: 'snackStall', roughness: 0.5 });
      emit(drawList, 'box', [3.15, 2.35, -4.45], [0, -0.4, 0], [2.0, 0.18, 1.3], [0.06, 0.52, 0.88], { roughness: 0.4 });
      // Platform wooden bench
      emit(drawList, 'box', [2.2, 0.46, -1.0], [0, -0.4, 0], [1.4, 0.10, 0.46], [0.54, 0.30, 0.14], { tex: 'wood' });
      emit(drawList, 'box', [2.2, 0.24, -1.0], [0, -0.4, 0], [1.2, 0.44, 0.36], [0.22, 0.24, 0.30], { metallic: 0.4 });
    }

    // Background 3D Passengers reacting on platform
    if (!isMoving && opts.includeCrowd !== false) {
      const bg1 = Chars.CharacterRegistry.getOrCreate({ id: 'bg_pass_1', name: 'Commuter', archetype: 'boy_hoodie', palette: { top: '#991b1b', bottom: '#1e293b', skin: '#dc9462' }, traits: [] });
      const bg2 = Chars.CharacterRegistry.getOrCreate({ id: 'bg_pass_2', name: 'Lady', archetype: 'girl', palette: { top: '#db2777', bottom: '#be185d', skin: '#e8a270' }, traits: ['long_hair'] });
      Chars.renderCharacter3D(drawList, fxList, bg1, { pos: [1.65, 0, -5.6], yaw: 0.1, scale: 0.85, pose: 'scaredRecoil', emotion: 'surprised' }, t + 0.4);
      Chars.renderCharacter3D(drawList, fxList, bg2, { pos: [2.45, 0, -5.2], yaw: -0.25, scale: 0.82, pose: 'scaredRecoil', emotion: 'scared' }, t + 0.9);
    }

    // Atmospheric mist & optional rain
    fxList.push({ tex: 'mist', mode: 0.0, tint: [0.58, 0.72, 0.92, 0.24], scroll: [t * 0.03, 0], model: Math3D.mat4TRS([-1.2, 1.0, -5.5], 0, 0, 0, [5.5, 2.4, 1]) });
    if (opts.rain) addRainFX(renderer, fxList, t, 40);

    return {
      skyColor: isNight ? '#0a1636' : '#60a5fa',
      groundColor: '#1e293b',
      fogColor: isNight ? '#0d1e48' : '#93c5fd',
      fogDensity: isNight ? 0.038 : 0.015,
      sunDir: isNight ? [0.4, 0.9, 0.5] : [0.5, 0.9, 0.6],
      sunColor: isNight ? [0.55, 0.68, 0.95] : [1.45, 1.38, 1.25],
      pointLights: [
        { pos: [-2.4, 1.6, -0.5], col: [2.8, 2.1, 1.0] }, // Train warm door glow
        { pos: [-0.3, 3.3, 1.0], col: [2.4, 1.8, 0.95] }, // Platform lamp 1
        { pos: [-0.3, 3.3, -4.0], col: [2.2, 1.7, 0.9] }, // Platform lamp 2
        { pos: [1.5, 2.4, -2.5], col: [1.4, 1.5, 1.8] }   // Cool ambient bounce
      ]
    };
  }

  function buildStreetOrTeaStall(drawList, fxList, renderer, opts, t) {
    const isNight = opts.timeOfDay !== 'day' || opts.env === 'neon_city' || opts.env === 'alley';
    const isStall = opts.env === 'tea_stall';
    const isAlley = opts.env === 'alley';
    const isNeon = opts.env === 'neon_city' || opts.env === 'city';
    addSkyDome3D(drawList, isNight ? 'night' : (opts.timeOfDay === 'sunset' ? 'sunset' : 'day'), t);

    emit(drawList, 'planeTiled', [0, 0, 0], [0, 0, 0], [18, 1, 22], [0.75, 0.78, 0.85], { tex: 'asphalt', roughness: isAlley || isNeon ? 0.25 : 0.72, metallic: 0.1, castShadow: false });
    if (!isAlley) {
      emit(drawList, 'box', [0, 0.06, -3.6], [0, 0, 0], [16, 0.12, 4.4], [0.58, 0.60, 0.65], { tex: 'stationTile', roughness: 0.7 });
    }

    if (isAlley) {
      // Narrow 3D Brick Alley Walls + Overhead Neon Signs + Crates & Trash Bins
      emit(drawList, 'box', [-2.6, 2.4, -2], [0, 0, 0], [0.4, 4.8, 16], [0.48, 0.34, 0.30], { tex: 'brick', roughness: 0.88 });
      emit(drawList, 'box', [2.6, 2.4, -2], [0, 0, 0], [0.4, 4.8, 16], [0.44, 0.32, 0.28], { tex: 'brick', roughness: 0.88 });
      addWorldProp3D(drawList, fxList, { type: 'neon_sign', pos: [-2.32, 1.3, -2.2], yaw: 1.57, color: '#22d3ee' }, t);
      addWorldProp3D(drawList, fxList, { type: 'neon_sign', pos: [2.32, 1.6, -4.5], yaw: -1.57, color: '#f472b6' }, t);
      addWorldProp3D(drawList, fxList, { type: 'crate', pos: [-1.8, 0, -1.6] }, t);
      addWorldProp3D(drawList, fxList, { type: 'trash', pos: [1.85, 0, -2.8] }, t);
      addWorldProp3D(drawList, fxList, { type: 'streetlamp', pos: [0.0, 0, -6.2] }, t);
    } else {
      // Multi-story buildings / storefronts with glowing windows & neon signs
      [[-4.2, '#b45309', '#22d3ee'], [-0.6, '#0284c7', '#f472b6'], [3.2, '#475569', '#facc15']].forEach(([bx, col, nCol], bi) => {
        const bh = isNeon ? (5.2 + (bi % 2) * 1.4) : 4.2;
        emit(drawList, 'box', [bx, bh * 0.5, -6.5], [0, 0, 0], [3.2, bh, 2.2], Math3D.hexToRgb01(col), { tex: 'brick', roughness: 0.78 });
        emit(drawList, 'box', [bx, 2.3, -5.36], [0, 0, 0], [1.1, 0.9, 0.08], [0.98, 0.88, 0.56], { emissive: isNight ? [0.85, 0.65, 0.25] : [0.15, 0.18, 0.22] });
        if (isNeon) {
          emit(drawList, 'box', [bx, 3.8, -5.36], [0, 0, 0], [1.1, 0.7, 0.08], [0.56, 0.88, 0.98], { emissive: [0.22, 0.65, 0.85] });
          addWorldProp3D(drawList, fxList, { type: 'neon_sign', pos: [bx, 0.15, -5.30], color: nCol, scale: 0.9 }, t);
        }
      });
      if (isNeon) {
        addWorldProp3D(drawList, fxList, { type: 'streetlamp', pos: [-2.4, 0, -1.8] }, t);
        addWorldProp3D(drawList, fxList, { type: 'streetlamp', pos: [2.6, 0, -2.0] }, t);
      }
    }

    if (isStall) {
      // 3D Chai Tapri Stall (counter, red-yellow canopy, kettle & steaming kulhad cups)
      emit(drawList, 'box', [2.1, 0.52, -1.6], [0, -0.35, 0], [1.9, 1.04, 0.95], [0.64, 0.34, 0.14], { tex: 'wood', roughness: 0.7 });
      emit(drawList, 'box', [2.1, 2.25, -1.6], [0.15, -0.35, 0], [2.2, 0.16, 1.35], [0.88, 0.18, 0.14], { roughness: 0.65 });
      emit(drawList, 'cylinder', [1.25, 1.15, -2.0], [0, 0, 0], [0.08, 2.3, 0.08], [0.42, 0.24, 0.10]);
      emit(drawList, 'cylinder', [2.95, 1.15, -1.3], [0, 0, 0], [0.08, 2.3, 0.08], [0.42, 0.24, 0.10]);
      emit(drawList, 'sphere', [1.75, 1.18, -1.45], [0, 0, 0], [0.34, 0.28, 0.34], [0.76, 0.80, 0.84], { metallic: 0.8, roughness: 0.25 });
      [2.15, 2.38, 2.58].forEach((cx, ci) => {
        emit(drawList, 'kulhadCup', [cx, 1.04, -1.25 - ci * 0.08], [0, 0, 0], [1.4, 1.4, 1.4], [0.74, 0.40, 0.22], { roughness: 0.78 });
      });
    }

    if (!isAlley) {
      addTree3D(drawList, -3.5, -2.8, 1.0, Math.sin(t * 1.5));
      addTree3D(drawList, 4.4, -3.2, 1.15, Math.cos(t * 1.3));
    }
    if (opts.rain) addRainFX(renderer, fxList, t, 36);

    return {
      skyColor: isNight ? '#0a1430' : '#38bdf8',
      groundColor: '#1e293b',
      fogColor: isNight ? '#112244' : '#bae6fd',
      fogDensity: isNight ? 0.032 : 0.015,
      sunDir: [0.55, 0.85, 0.6],
      sunColor: isNight ? [0.52, 0.66, 0.95] : [1.45, 1.38, 1.24],
      pointLights: isNeon || isAlley ? [
        { pos: [-2.0, 2.8, -2.0], col: [0.4, 2.2, 2.6] },
        { pos: [2.2, 2.8, -3.0], col: [2.5, 0.7, 1.8] },
        { pos: [0.0, 3.2, -5.0], col: [2.2, 1.8, 1.0] },
        { pos: [0, 1.5, 1.5], col: [1.0, 1.2, 1.6] }
      ] : [
        { pos: [2.1, 2.0, -1.4], col: [2.2, 1.6, 0.8] },
        { pos: [-2.0, 2.8, -2.5], col: [1.6, 1.4, 1.1] },
        { pos: [0, 0, 0], col: [0, 0, 0] },
        { pos: [0, 0, 0], col: [0, 0, 0] }
      ]
    };
  }

  function buildIndoorRoom(drawList, fxList, opts, t) {
    const env = opts.env;
    const isSchool = env === 'school';
    const isHospital = env === 'hospital';
    const isOffice = env === 'office';
    const isCafe = env === 'restaurant';
    const isMall = env === 'shopping_mall';

    const wallCol = isHospital ? [0.88, 0.94, 0.98]
      : (isSchool ? [0.95, 0.91, 0.78]
      : (isCafe ? [0.88, 0.74, 0.62]
      : (isOffice ? [0.82, 0.87, 0.93]
      : [0.93, 0.86, 0.76])));
    const floorTex = (isOffice || isCafe || env === 'house') ? 'wood' : 'stationTile';

    // Floor, Back Wall, Left/Right Walls, Ceiling
    emit(drawList, 'planeTiled', [0, 0, 0], [0, 0, 0], [10, 1, 10], [0.88, 0.88, 0.92], { tex: floorTex, roughness: isMall ? 0.18 : 0.55, castShadow: false });
    emit(drawList, 'box', [0, 2.4, -4.2], [0, 0, 0], [10, 4.8, 0.25], wallCol, { roughness: 0.85, castShadow: false });
    emit(drawList, 'box', [-4.8, 2.4, 0], [0, 0, 0], [0.25, 4.8, 10], Math3D.tintRgb(wallCol, 0.92), { roughness: 0.85, castShadow: false });
    emit(drawList, 'box', [4.8, 2.4, 0], [0, 0, 0], [0.25, 4.8, 10], Math3D.tintRgb(wallCol, 0.92), { roughness: 0.85, castShadow: false });

    // Window with daylight/moonlight glow
    emit(drawList, 'box', [-2.1, 2.3, -4.02], [0, 0, 0], [1.6, 1.4, 0.1], [0.58, 0.84, 0.98], { emissive: [0.45, 0.68, 0.85], roughness: 0.2 });

    if (isSchool) {
      // Green Blackboard + Desks
      emit(drawList, 'box', [0.6, 2.2, -4.02], [0, 0, 0], [2.8, 1.35, 0.08], [0.08, 0.36, 0.22], { roughness: 0.8 });
      emit(drawList, 'box', [0, 0.45, -1.8], [0, 0, 0], [1.4, 0.8, 0.65], [0.68, 0.44, 0.22], { tex: 'wood' });
    } else if (isHospital) {
      // Red Medical Cross + Bed + Monitor
      emit(drawList, 'box', [0.6, 2.5, -4.02], [0, 0, 0], [0.8, 0.22, 0.08], [0.92, 0.16, 0.16]);
      emit(drawList, 'box', [0.6, 2.5, -4.02], [0, 0, 0], [0.22, 0.8, 0.08], [0.92, 0.16, 0.16]);
      emit(drawList, 'box', [1.8, 0.45, -2.4], [0, 0, 0], [1.9, 0.55, 0.95], [0.96, 0.98, 1.0]);
    } else if (isOffice) {
      // Executive wooden desk + laptop
      emit(drawList, 'box', [0.2, 0.44, -1.8], [0, 0, 0], [2.1, 0.88, 0.9], [0.52, 0.28, 0.12], { tex: 'wood' });
      emit(drawList, 'box', [0.3, 1.05, -1.75], [-0.25, 0, 0], [0.55, 0.36, 0.04], [0.22, 0.72, 0.96], { emissive: [0.18, 0.45, 0.68] });
    } else if (isCafe) {
      // Service counter + pendant lights
      emit(drawList, 'box', [1.2, 0.55, -2.6], [0, 0, 0], [2.6, 1.1, 0.85], [0.56, 0.30, 0.14], { tex: 'wood' });
      emit(drawList, 'sphere', [-1.2, 3.2, -1.2], [0, 0, 0], [0.38, 0.38, 0.38], [1.0, 0.88, 0.55], { emissive: [1.0, 0.8, 0.38] });
    } else if (isMall) {
      // Mall pillars + glowing storefront
      emit(drawList, 'cylinder', [-2.8, 2.2, -2.2], [0, 0, 0], [0.42, 4.4, 0.42], [0.85, 0.88, 0.92], { roughness: 0.25 });
      emit(drawList, 'cylinder', [2.8, 2.2, -2.2], [0, 0, 0], [0.42, 4.4, 0.42], [0.85, 0.88, 0.92], { roughness: 0.25 });
      emit(drawList, 'box', [0, 2.0, -3.98], [0, 0, 0], [3.6, 2.2, 0.12], [0.95, 0.84, 0.64], { emissive: [0.35, 0.28, 0.16] });
    } else {
      // Cozy House / Living Room (sofa + coffee table + lamp)
      emit(drawList, 'box', [-0.4, 0.42, -2.8], [0, 0, 0], [2.2, 0.78, 0.9], [0.22, 0.48, 0.78], { tex: 'knit', roughness: 0.85 });
      emit(drawList, 'box', [-0.4, 0.25, -1.3], [0, 0, 0], [1.2, 0.35, 0.65], [0.58, 0.34, 0.15], { tex: 'wood' });
    }

    addGlowHalo(fxList, [0, 3.6, -1.2], 1.8, [1.0, 0.92, 0.72, 0.28]);
    return {
      skyColor: '#cbd5e1',
      groundColor: '#475569',
      fogColor: '#cbd5e1',
      fogDensity: 0.012,
      sunDir: [-0.35, 0.9, 0.65],
      sunColor: [1.35, 1.30, 1.20],
      pointLights: [
        { pos: [0, 3.4, -1.2], col: [2.4, 2.1, 1.7] },
        { pos: [-2.0, 2.4, -3.4], col: [1.4, 1.7, 2.1] },
        { pos: [0, 0, 0], col: [0, 0, 0] },
        { pos: [0, 0, 0], col: [0, 0, 0] }
      ]
    };
  }

  function buildOutdoorNature(drawList, fxList, renderer, opts, t) {
    const env = opts.env;
    const isNight = opts.timeOfDay === 'night' || (env === 'forest' && opts.timeOfDay !== 'day');
    const isMountain = env === 'mountains';
    const isVillage = env === 'village';
    const isPark = env === 'park';
    addSkyDome3D(drawList, isNight ? 'night' : (opts.timeOfDay === 'sunset' ? 'sunset' : 'day'), t);

    emit(drawList, 'planeTiled', [0, 0, 0], [0, 0, 0], [22, 1, 22], [0.85, 0.92, 0.85], { tex: 'grass', roughness: 0.88, castShadow: false });
    if (isPark) {
      addWorldProp3D(drawList, fxList, { type: 'streetlamp', pos: [-2.3, 0, -1.9] }, t);
      addWorldProp3D(drawList, fxList, { type: 'streetlamp', pos: [2.3, 0, -3.5] }, t);
    }
    if (isPark || isVillage) {
      emit(drawList, 'box', [0, 0.015, 0], [0, 0, 0], [2.2, 0.03, 18], [0.76, 0.68, 0.56], { roughness: 0.8, castShadow: false });
    }
    if (isPark) {
      emit(drawList, 'box', [-1.8, 0.42, -1.8], [0, 0.35, 0], [1.4, 0.10, 0.48], [0.54, 0.30, 0.14], { tex: 'wood' });
    }
    if (isMountain) {
      [[-5.0, -9.5, 5.2], [0.5, -11.5, 6.8], [5.5, -9.8, 5.5]].forEach(([mx, mz, mh]) => {
        emit(drawList, 'cone', [mx, mh * 0.5, mz], [0, 0, 0], [5.6, mh, 5.6], [0.34, 0.40, 0.50], { roughness: 0.9 });
        emit(drawList, 'cone', [mx, mh * 0.84, mz], [0, 0, 0], [1.9, mh * 0.32, 1.9], [0.95, 0.97, 1.0], { roughness: 0.6 });
      });
    }
    if (isVillage) {
      [[-2.8, -4.8], [2.6, -5.2]].forEach(([hx, hz]) => {
        emit(drawList, 'box', [hx, 0.95, hz], [0, 0, 0], [2.2, 1.9, 1.8], [0.88, 0.76, 0.56], { tex: 'brick', roughness: 0.88 });
        emit(drawList, 'cone', [hx, 2.35, hz], [0, 0.78, 0], [2.9, 1.1, 2.5], [0.72, 0.32, 0.16], { roughness: 0.85 });
      });
    }

    const sway = Math.sin(t * 1.4);
    [[-3.6, -2.5, 1.1], [3.8, -2.9, 1.2], [-2.5, -6.4, 1.3], [2.9, -6.8, 1.15]].forEach(([tx, tz, ts]) => {
      addTree3D(drawList, tx, tz, ts, sway);
    });
    if (opts.rain) addRainFX(renderer, fxList, t, 40);

    return {
      skyColor: isNight ? '#0c1b3a' : '#38bdf8',
      groundColor: isNight ? '#132a1a' : '#2e6f2c',
      fogColor: isNight ? '#16294a' : '#bae6fd',
      fogDensity: isNight ? 0.036 : 0.012,
      sunDir: [0.55, 0.88, 0.52],
      sunColor: isNight ? [0.58, 0.70, 0.95] : [1.50, 1.42, 1.25],
      pointLights: isNight
        ? [{ pos: [0, 2.2, -1.5], col: [2.0, 1.6, 0.9] }, { pos: [0, 0, 0], col: [0, 0, 0] }, { pos: [0, 0, 0], col: [0, 0, 0] }, { pos: [0, 0, 0], col: [0, 0, 0] }]
        : [{ pos: [0, 0, 0], col: [0, 0, 0] }, { pos: [0, 0, 0], col: [0, 0, 0] }, { pos: [0, 0, 0], col: [0, 0, 0] }, { pos: [0, 0, 0], col: [0, 0, 0] }]
    };
  }

  function buildHaveliCourtyard(drawList, fxList, renderer, opts, t) {
    emit(drawList, 'planeTiled', [0, 0, 0], [0, 0, 0], [10, 1, 12], [0.46, 0.56, 0.62], { tex: 'stationTile', roughness: 0.48, castShadow: false });
    emit(drawList, 'box', [0, 2.1, -3.4], [0, 0, 0], [9.5, 4.2, 0.3], [0.68, 0.52, 0.46], { tex: 'brick', roughness: 0.88 });
    // Cobalt double doors
    emit(drawList, 'box', [0, 1.45, -3.22], [0, 0, 0], [1.75, 2.75, 0.14], [0.09, 0.28, 0.58], { roughness: 0.45 });
    // Flickering doorframe lanterns
    [-1.15, 1.15].forEach(lx => {
      emit(drawList, 'cylinder', [lx, 2.2, -3.0], [0, 0, 0], [0.18, 0.26, 0.18], [0.98, 0.90, 0.55], { emissive: [1.0, 0.82, 0.38] });
      addGlowHalo(fxList, [lx, 2.2, -2.9], 1.1, [0.98, 0.90, 0.58, 0.45]);
    });
    if (opts.rain !== false) addRainFX(renderer, fxList, t, 42);
    return {
      skyColor: '#0c1c3e',
      groundColor: '#1c2b33',
      fogColor: '#132852',
      fogDensity: 0.042,
      sunDir: [0.35, 0.8, 0.6],
      sunColor: [0.55, 0.68, 0.95],
      pointLights: [
        { pos: [-1.15, 2.2, -2.6], col: [2.6, 2.0, 1.0] },
        { pos: [1.15, 2.2, -2.6], col: [2.6, 2.0, 1.0] },
        { pos: [0, 1.2, -2.4], col: [0.5, 0.8, 1.4] },
        { pos: [0, 0, 0], col: [0, 0, 0] }
      ]
    };
  }

  function buildEnvironment3D(drawList, fxList, renderer, envRaw, opts = {}, t = 0) {
    const env = normalizeEnvName(envRaw);
    const mergedOpts = { ...opts, env };
    let lighting;
    if (env === 'railway_station' || env === 'moving_train') lighting = buildRailwayStation(drawList, fxList, renderer, mergedOpts, t);
    else if (env === 'street' || env === 'tea_stall' || env === 'city' || env === 'neon_city' || env === 'alley') lighting = buildStreetOrTeaStall(drawList, fxList, renderer, mergedOpts, t);
    else if (['house', 'school', 'restaurant', 'shopping_mall', 'hospital', 'office'].includes(env)) lighting = buildIndoorRoom(drawList, fxList, mergedOpts, t);
    else if (env === 'haveli_courtyard') lighting = buildHaveliCourtyard(drawList, fxList, renderer, mergedOpts, t);
    else lighting = buildOutdoorNature(drawList, fxList, renderer, mergedOpts, t);

    if (Array.isArray(opts.props)) {
      opts.props.forEach(p => addWorldProp3D(drawList, fxList, p, t));
    }
    return lighting;
  }

  return {
    normalizeEnvName,
    addWorldProp3D,
    buildEnvironment3D
  };
});
