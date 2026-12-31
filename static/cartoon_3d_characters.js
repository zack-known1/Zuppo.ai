/**
 * Modular 3D Cartoon Character Creation, Rigging, Expression & Animation System
 * Supports reusable locked character identities, multiple archetypes (Indian cartoon boy,
 * adults, girls, seniors, professions, animals, fantasy, custom), full skeletal animation,
 * facial expressions + lip-sync, and 4-view / 6-expression character reference sheets.
 */
(function (root, factory) {
  'use strict';
  const api = factory(
    (typeof module === 'object' && module.exports) ? require('./cartoon_3d_engine.js') : (root && root.Cartoon3DEngine)
  );
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.Cartoon3DCharacters = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Engine) {
  'use strict';

  const Math3D = Engine.Math3D;
  const BoneNode = Engine.BoneNode;

  // =========================================================================
  // 1. DEFAULT CHARACTER PRESETS & PROFILE NORMALIZATION
  // =========================================================================
  const DEFAULT_HERO_BOY = {
    id: 'arjun_3d',
    name: 'Arjun (Cute Cartoon Boy)',
    archetype: 'boy_hoodie',
    species: 'human',
    ageGroup: 'teen',
    appearance: '13-year-old cute Indian cartoon boy, slightly chubby round face, large expressive brown eyes, thick black eyebrows, small rounded nose, short dark navy-black hair',
    clothing: 'royal-blue hoodie with white drawstrings, dark grey trousers, red and white sneakers',
    proportions: { headScale: 1.24, bodyWidth: 1.0, heightScale: 0.94, chubbiness: 1.15 },
    face: { eyeSize: 1.22, irisColor: '#6e3514', browThickness: 1.25, noseSize: 1.0, hairStyle: 'boy_bangs' },
    palette: {
      skin: '#e89c65',
      skinShade: '#c67445',
      top: '#1d4ed8',
      topShade: '#1e3a8a',
      bottom: '#334155',
      hair: '#0f172a',
      shoe: '#dc2626',
      shoeSole: '#f8fafc',
      drawstring: '#f8fafc'
    },
    materials: { skinRoughness: 0.54, fabricRoughness: 0.84, subsurface: 0.45, rimStrength: 0.34 },
    traits: ['hoodie', 'drawstrings', 'sneakers'],
    voice: { hz: 205, pitch: 1.15, rate: 1.05, gender: 'boy' },
    animationPresets: ['run', 'holdTray', 'scaredRecoil', 'walk', 'talk', 'laugh', 'cry']
  };

  const DEFAULT_UNCLE = {
    id: 'uncle_3d',
    name: 'Sharma Uncle (Chaser / Passenger)',
    archetype: 'uncle_sweater',
    species: 'human',
    ageGroup: 'adult',
    appearance: 'balding Indian uncle with side hair fringe, round glasses, bushy black moustache, expressive thick eyebrows',
    clothing: 'green knitted sweater over white collared shirt, khaki trousers, dark leather shoes',
    proportions: { headScale: 1.12, bodyWidth: 1.18, heightScale: 1.06, chubbiness: 0.95 },
    face: { eyeSize: 1.04, irisColor: '#4a2511', browThickness: 1.35, noseSize: 1.15, hairStyle: 'balding_fringe' },
    palette: {
      skin: '#e29660',
      skinShade: '#bd6f3e',
      top: '#15803d',
      topShade: '#14532d',
      bottom: '#d6c7a9',
      hair: '#111827',
      shoe: '#1e293b',
      shoeSole: '#0f172a',
      collar: '#f8fafc'
    },
    materials: { skinRoughness: 0.56, fabricRoughness: 0.88, subsurface: 0.42, rimStrength: 0.30 },
    traits: ['sweater', 'glasses', 'moustache', 'collar'],
    voice: { hz: 138, pitch: 0.82, rate: 0.98, gender: 'male' },
    animationPresets: ['chase', 'leanOut', 'walk', 'point', 'talk', 'angry']
  };

  const CharacterRegistry = {
    _cache: new Map(),
    clear() { this._cache.clear(); },
    getOrCreate(rawDef, fallbackId = 'char1') {
      const id = String((rawDef && rawDef.id) || fallbackId || 'char1');
      const sig = JSON.stringify(rawDef || {});
      const prev = this._cache.get(id);
      if (prev && prev._sig === sig) return prev;
      const asset = normalizeCharacterProfile(rawDef, id);
      asset._sig = sig;
      this._cache.set(id, asset);
      return asset;
    }
  };

  function normalizeCharacterProfile(raw, fallbackId = 'char1') {
    const r = raw && typeof raw === 'object' ? raw : {};
    const id = String(r.id || fallbackId || 'char1');
    const name = String(r.name || 'Character');
    const lowAll = `${id} ${name} ${r.appearance || ''} ${r.clothing || ''} ${(r.traits || []).join(' ')}`.toLowerCase();
    const traits = Array.isArray(r.traits) ? r.traits.map(t => String(t).toLowerCase()) : [];

    // Detect if this matches the cute cartoon boy or balding uncle or another archetype
    const isBoyPreset = r.archetype === 'boy_hoodie' || /arjun|boy|ladka|hoodie|teen|hero|kid|timmy|raju|pappu/.test(lowAll) && !/uncle|balding|elder|grand|boss|kaka|man/.test(lowAll);
    const isUnclePreset = r.archetype === 'uncle_sweater' || /uncle|chacha|kaka|balding|sweater|ticket|master|boss/.test(lowAll);

    const base = isUnclePreset ? DEFAULT_UNCLE : (isBoyPreset ? DEFAULT_HERO_BOY : DEFAULT_HERO_BOY);
    const palIn = (r.palette && typeof r.palette === 'object') ? r.palette : {};
    const species = String(r.species || base.species || 'human').toLowerCase();

    const palette = {
      skin: palIn.skin || r.skin || base.palette.skin,
      skinShade: palIn.skinShade || r.skinShade || base.palette.skinShade,
      top: palIn.fur || palIn.top || r.top || base.palette.top,
      topShade: palIn.furDark || palIn.topShade || r.topShade || base.palette.topShade,
      bottom: palIn.bottom || r.bottom || r.hem || base.palette.bottom,
      hair: palIn.hair || r.hair || base.palette.hair,
      shoe: palIn.shoe || r.shoe || (isBoyPreset && !palIn.top ? '#dc2626' : '#1e293b'),
      shoeSole: palIn.shoeSole || '#f8fafc',
      veil: palIn.veil || r.veil || '',
      trim: palIn.trim || r.trim || '#eab308',
      belly: palIn.belly || palIn.skin || '#f1c294',
      drawstring: palIn.drawstring || '#f8fafc',
      collar: palIn.collar || '#f8fafc'
    };

    const propsIn = r.proportions || {};
    const faceIn = r.face || {};
    const matIn = r.materials || {};
    const isGirl = /girl|woman|lady|female|priya|meera|simran|kavya|maya|lily|grandmother|dadi|nani|bride|ghoonghat|saree/.test(lowAll) || traits.includes('saree') || traits.includes('long_hair') || traits.includes('bun') || traits.includes('veil_ghoonghat');
    const isElder = /grand|elder|old|dadi|dada|nani|nana|baba/.test(lowAll);
    const isKid = /kid|young|child|boy|teen|arjun|timmy|lily/.test(lowAll);

    const proportions = {
      headScale: Number(propsIn.headScale) || (isKid ? 1.24 : (isUnclePreset ? 1.12 : 1.14)),
      bodyWidth: Number(propsIn.bodyWidth) || (isUnclePreset ? 1.16 : (isGirl ? 0.92 : 1.0)),
      heightScale: Number(propsIn.heightScale) || (isKid ? 0.94 : (isUnclePreset ? 1.06 : 1.0)),
      chubbiness: Number(propsIn.chubbiness) || (isKid ? 1.15 : 0.85)
    };

    let hairStyle = faceIn.hairStyle || 'boy_bangs';
    if (isUnclePreset || traits.includes('balding')) hairStyle = 'balding_fringe';
    else if (traits.includes('veil_ghoonghat')) hairStyle = 'veiled';
    else if (traits.includes('turban')) hairStyle = 'turban';
    else if (traits.includes('bun')) hairStyle = 'bun';
    else if (traits.includes('long_hair') || isGirl) hairStyle = 'long_hair';

    return {
      id,
      name,
      species,
      archetype: r.archetype || (isUnclePreset ? 'uncle_sweater' : (isGirl ? 'girl' : 'boy_hoodie')),
      ageGroup: r.ageGroup || (isKid ? 'teen' : (isElder ? 'elder' : 'adult')),
      appearance: r.appearance || base.appearance,
      clothing: r.clothing || base.clothing,
      proportions,
      face: {
        eyeSize: Number(faceIn.eyeSize) || (isKid ? 1.22 : 1.06),
        irisColor: faceIn.irisColor || '#6e3514',
        browThickness: Number(faceIn.browThickness) || 1.2,
        noseSize: Number(faceIn.noseSize) || (isUnclePreset ? 1.15 : 0.95),
        hairStyle
      },
      palette,
      materials: {
        skinRoughness: Number(matIn.skinRoughness) || 0.54,
        fabricRoughness: Number(matIn.fabricRoughness) || 0.85,
        subsurface: Number(matIn.subsurface) || 0.45,
        rimStrength: Number(matIn.rimStrength) || 0.34
      },
      traits: Array.from(new Set([
        ...traits,
        ...(isBoyPreset && !traits.length ? ['hoodie', 'drawstrings', 'sneakers'] : []),
        ...(isUnclePreset && !traits.includes('glasses') ? ['glasses', 'moustache', 'sweater'] : []),
        ...(r.hasGlasses ? ['glasses'] : []),
        ...(r.moustache ? ['moustache'] : []),
        ...(r.hasBeard ? ['beard'] : []),
        ...(r.hasTie ? ['tie'] : []),
        ...(r.hasBun ? ['bun'] : []),
        ...(r.hasCrown ? ['crown'] : []),
        ...(r.hasHat ? ['cap'] : [])
      ])),
      voice: r.voice || {
        hz: Number(r.voiceHz) || (isGirl ? 225 : (isKid ? 205 : 145)),
        pitch: isGirl ? 1.2 : (isKid ? 1.12 : 0.88),
        rate: 1.0,
        gender: isGirl ? 'female' : (isKid ? 'boy' : 'male')
      },
      animationPresets: r.animationPresets || base.animationPresets
    };
  }

  // =========================================================================
  // 2. SKELETAL RIGGING & PROCEDURAL ANIMATION CONTROLLER
  // =========================================================================
  function createSkeleton(pos = [0, 0, 0], yaw = 0, scale = 1.0) {
    const root = new BoneNode('root', null, { pos, rot: [0, yaw, 0], scale: [scale, scale, scale] });
    const pelvis = new BoneNode('pelvis', root, { pos: [0, 0.56, 0] });
    const spine = new BoneNode('spine', pelvis, { pos: [0, 0.08, 0] });
    const chest = new BoneNode('chest', spine, { pos: [0, 0.22, 0] });
    const neck = new BoneNode('neck', chest, { pos: [0, 0.16, 0] });
    const head = new BoneNode('head', neck, { pos: [0, 0.24, 0] });

    const shoulderL = new BoneNode('shoulderL', chest, { pos: [-0.21, 0.08, 0] });
    const forearmL = new BoneNode('forearmL', shoulderL, { pos: [0, -0.24, 0] });
    const handL = new BoneNode('handL', forearmL, { pos: [0, -0.24, 0] });

    const shoulderR = new BoneNode('shoulderR', chest, { pos: [0.21, 0.08, 0] });
    const forearmR = new BoneNode('forearmR', shoulderR, { pos: [0, -0.24, 0] });
    const handR = new BoneNode('handR', forearmR, { pos: [0, -0.24, 0] });

    const hipL = new BoneNode('hipL', pelvis, { pos: [-0.10, -0.04, 0] });
    const shinL = new BoneNode('shinL', hipL, { pos: [0, -0.26, 0] });
    const footL = new BoneNode('footL', shinL, { pos: [0, -0.24, 0] });

    const hipR = new BoneNode('hipR', pelvis, { pos: [0.10, -0.04, 0] });
    const shinR = new BoneNode('shinR', hipR, { pos: [0, -0.26, 0] });
    const footR = new BoneNode('footR', shinR, { pos: [0, -0.24, 0] });

    return {
      root, pelvis, spine, chest, neck, head,
      shoulderL, forearmL, handL,
      shoulderR, forearmR, handR,
      hipL, shinL, footL,
      hipR, shinR, footR
    };
  }

  function applyAnimationClip(skel, animName, t, opts = {}) {
    const a = String(animName || 'idle').toLowerCase();
    const isSpeaking = Boolean(opts.isSpeaking);
    const breath = Math.sin(t * 2.6) * 0.015;
    skel.chest.pos[1] = 0.22 + breath;

    if (a === 'run' || a === 'runwithtray' || a === 'holdtray' || a === 'chase') {
      const freq = a === 'chase' ? 11.5 : 12.5;
      const ph = t * freq;
      const sw = Math.sin(ph);
      const lift = Math.abs(Math.cos(ph));
      skel.pelvis.pos[1] = 0.54 + lift * 0.06;
      skel.spine.rot[0] = 0.28; // dynamic forward lean
      skel.spine.rot[1] = sw * 0.14;
      skel.head.rot[0] = -0.16;
      skel.head.rot[1] = -sw * 0.08 + (opts.headYaw || 0);

      // Legs pumping
      skel.hipL.rot[0] = sw * 0.85;
      skel.shinL.rot[0] = sw > 0 ? -0.35 : -0.95 * Math.abs(sw);
      skel.footL.rot[0] = sw * 0.25;

      skel.hipR.rot[0] = -sw * 0.85;
      skel.shinR.rot[0] = sw < 0 ? -0.35 : -0.95 * Math.abs(sw);
      skel.footR.rot[0] = -sw * 0.25;

      if (a === 'runwithtray' || a === 'holdtray') {
        // Right arm carries tray steadily forward-side; left arm reaches forward in panic!
        skel.shoulderR.rot = [-0.55, 0.15, -0.35];
        skel.forearmR.rot = [-1.15, 0, 0.15];
        skel.shoulderL.rot = [-0.85 + sw * 0.2, 0.15, 0.42];
        skel.forearmL.rot = [-0.45, 0, 0];
      } else if (a === 'chase') {
        // Right arm raised high holding stick, left arm pumping back
        skel.shoulderR.rot = [-2.15 + Math.sin(ph * 0.5) * 0.18, 0.1, -0.35];
        skel.forearmR.rot = [-0.45, 0, 0];
        skel.shoulderL.rot = [0.65 * sw, 0, 0.28];
        skel.forearmL.rot = [-0.75, 0, 0];
      } else {
        skel.shoulderL.rot = [-sw * 0.85, 0, 0.22];
        skel.forearmL.rot = [-0.85, 0, 0];
        skel.shoulderR.rot = [sw * 0.85, 0, -0.22];
        skel.forearmR.rot = [-0.85, 0, 0];
      }
    } else if (a === 'walk') {
      const ph = t * 6.5;
      const sw = Math.sin(ph);
      skel.pelvis.pos[1] = 0.56 + Math.abs(Math.cos(ph)) * 0.025;
      skel.spine.rot[0] = 0.06;
      skel.spine.rot[1] = sw * 0.07;
      skel.hipL.rot[0] = sw * 0.48;
      skel.shinL.rot[0] = sw > 0 ? -0.15 : -0.45 * Math.abs(sw);
      skel.hipR.rot[0] = -sw * 0.48;
      skel.shinR.rot[0] = sw < 0 ? -0.15 : -0.45 * Math.abs(sw);
      skel.shoulderL.rot = [-sw * 0.42, 0, 0.14];
      skel.forearmL.rot = [-0.28, 0, 0];
      skel.shoulderR.rot = [sw * 0.42, 0, -0.14];
      skel.forearmR.rot = [-0.28, 0, 0];
    } else if (a === 'jump' || a === 'celebrate') {
      const ph = Math.abs(Math.sin(t * 4.5));
      skel.pelvis.pos[1] = 0.58 + ph * 0.26;
      skel.hipL.rot[0] = -ph * 0.45; skel.shinL.rot[0] = ph * 0.7;
      skel.hipR.rot[0] = -ph * 0.45; skel.shinR.rot[0] = ph * 0.7;
      skel.shoulderL.rot = [-2.35, 0, 0.38];
      skel.shoulderR.rot = [-2.35, 0, -0.38];
    } else if (a === 'sit') {
      skel.pelvis.pos[1] = 0.34;
      skel.hipL.rot[0] = -1.45; skel.shinL.rot[0] = 1.45;
      skel.hipR.rot[0] = -1.45; skel.shinR.rot[0] = 1.45;
      skel.shoulderL.rot = [-0.25, 0, 0.18]; skel.forearmL.rot = [-0.55, 0, 0];
      skel.shoulderR.rot = [-0.25, 0, -0.18]; skel.forearmR.rot = [-0.55, 0, 0];
    } else if (a === 'fall') {
      skel.pelvis.pos[1] = 0.24;
      skel.root.rot[0] = 1.25;
      skel.shoulderL.rot = [-1.2, 0, 0.8];
      skel.shoulderR.rot = [-1.0, 0, -0.9];
      skel.hipL.rot[0] = -0.3; skel.hipR.rot[0] = 0.25;
    } else if (a === 'leanout') {
      skel.spine.rot[0] = 0.38;
      skel.spine.rot[2] = -0.18;
      skel.shoulderR.rot = [-1.45, -0.25, -0.25];
      skel.forearmR.rot = [-0.15, 0, 0];
      skel.shoulderL.rot = [-0.85, 0, 0.35];
      skel.forearmL.rot = [-0.75, 0, 0];
    } else if (a === 'scaredrecoil') {
      const sh = Math.sin(t * 22) * 0.03;
      skel.spine.rot[0] = -0.14;
      skel.pelvis.pos[0] = sh;
      skel.shoulderL.rot = [-1.35, 0, 0.45]; skel.forearmL.rot = [-0.9, 0, 0];
      skel.shoulderR.rot = [-1.35, 0, -0.45]; skel.forearmR.rot = [-0.9, 0, 0];
      skel.head.rot[0] = -0.08;
    } else if (a === 'cry') {
      const sob = Math.sin(t * 8.0) * 0.05;
      skel.spine.rot[0] = 0.18 + sob;
      skel.head.rot[0] = 0.22;
      skel.shoulderL.rot = [-1.65, 0.3, 0.15]; skel.forearmL.rot = [-1.35, 0, 0];
      skel.shoulderR.rot = [-1.65, -0.3, -0.15]; skel.forearmR.rot = [-1.35, 0, 0];
    } else if (a === 'laugh') {
      const bounce = Math.abs(Math.sin(t * 10.0)) * 0.06;
      skel.spine.rot[0] = -0.15 - bounce;
      skel.head.rot[0] = -0.22 - bounce;
      skel.shoulderL.rot = [-0.45, 0, 0.35]; skel.forearmL.rot = [-1.1, 0, 0];
      skel.shoulderR.rot = [-0.45, 0, -0.35]; skel.forearmR.rot = [-1.1, 0, 0];
    } else if (a === 'point') {
      skel.shoulderR.rot = [-1.45, -0.15, -0.12];
      skel.forearmR.rot = [-0.1, 0, 0];
      skel.shoulderL.rot = [0.08, 0, 0.16];
      skel.forearmL.rot = [-0.3, 0, 0];
    } else if (a === 'wave') {
      skel.shoulderR.rot = [-2.25, 0, -0.35 - Math.sin(t * 8.5) * 0.25];
      skel.forearmR.rot = [-0.45 + Math.sin(t * 8.5) * 0.3, 0, 0];
      skel.shoulderL.rot = [0.05, 0, 0.14];
    } else if (a === 'lookaround') {
      skel.head.rot[1] = Math.sin(t * 2.2) * 0.55;
      skel.head.rot[0] = Math.sin(t * 1.4) * 0.08;
      skel.shoulderL.rot = [0.05, 0, 0.14];
      skel.shoulderR.rot = [0.05, 0, -0.14];
    } else if (a === 'turn') {
      skel.root.rot[1] += Math.sin(t * 1.8) * 1.1;
    } else if (a === 'talk' || isSpeaking) {
      const g = Math.sin(t * 5.2);
      skel.head.rot[0] = Math.sin(t * 3.4) * 0.06;
      skel.head.rot[1] = Math.cos(t * 2.1) * 0.08;
      skel.shoulderL.rot = [-0.55 + g * 0.22, 0.1, 0.26];
      skel.forearmL.rot = [-0.85 + g * 0.18, 0, 0];
      skel.shoulderR.rot = [-0.62 - g * 0.22, -0.1, -0.26];
      skel.forearmR.rot = [-0.85 - g * 0.18, 0, 0];
    } else {
      // Natural idle breathing & subtle weight sway
      skel.pelvis.rot[2] = Math.sin(t * 1.4) * 0.025;
      skel.shoulderL.rot = [0.04, 0, 0.14 + breath * 0.5];
      skel.forearmL.rot = [-0.22, 0, 0];
      skel.shoulderR.rot = [0.04, 0, -0.14 - breath * 0.5];
      skel.forearmR.rot = [-0.22, 0, 0];
      skel.head.rot[1] = (opts.headYaw || 0) + Math.sin(t * 1.1) * 0.05;
    }

    skel.root.updateWorldMatrix(null);
  }

  // =========================================================================
  // 3. CHARACTER 3D DRAW LIST BUILDER (GENUINE GEOMETRY, CLOTHING & FACE RIG)
  // =========================================================================
  function emitBonePart(drawList, bone, localOffset, localRot, localScale, mesh, color, matOpts = {}) {
    const localM = Math3D.mat4TRS(localOffset, localRot[0] || 0, localRot[1] || 0, localRot[2] || 0, localScale);
    const model = Math3D.mat4Multiply(bone.worldMatrix, localM);
    drawList.push({
      mesh,
      model,
      color,
      tex: matOpts.tex || null,
      roughness: matOpts.roughness ?? 0.65,
      metallic: matOpts.metallic ?? 0.0,
      emissive: matOpts.emissive || [0, 0, 0],
      subsurface: matOpts.subsurface ?? 0.15,
      rimColor: matOpts.rimColor || [0.50, 0.76, 1.0],
      rimStrength: matOpts.rimStrength ?? 0.28,
      castShadow: matOpts.castShadow !== false
    });
  }

  function renderCharacter3D(drawList, fxList, charAsset, opts = {}, t = 0) {
    const pos = opts.pos || [0, 0, 0];
    const yaw = opts.yaw ?? 0;
    const scale = opts.scale ?? 1.0;
    const anim = opts.pose || opts.anim || 'idle';
    const emotion = String(opts.emotion || 'neutral').toLowerCase();
    const isSpeaking = Boolean(opts.isSpeaking);
    const mouthOpen = opts.mouthOpen ? 1.0 : (isSpeaking ? (0.35 + 0.55 * Math.abs(Math.sin(t * 14.0))) : 0.0);

    const skel = createSkeleton(pos, yaw, scale * charAsset.proportions.heightScale);
    applyAnimationClip(skel, anim, t, { isSpeaking, headYaw: opts.headYaw || 0 });

    const pal = charAsset.palette;
    const skin = Math3D.hexToRgb01(pal.skin);
    const skinShade = Math3D.hexToRgb01(pal.skinShade);
    const top = Math3D.hexToRgb01(pal.top);
    const bottom = Math3D.hexToRgb01(pal.bottom);
    const hair = Math3D.hexToRgb01(pal.hair);
    const shoe = Math3D.hexToRgb01(pal.shoe);
    const sole = Math3D.hexToRgb01(pal.shoeSole);
    const dark = [0.06, 0.07, 0.10];
    const white = [0.97, 0.98, 1.0];
    const iris = Math3D.hexToRgb01(charAsset.face.irisColor || '#6e3514');
    const bw = charAsset.proportions.bodyWidth;
    const hs = charAsset.proportions.headScale;
    const traits = charAsset.traits;
    const matSkin = { roughness: charAsset.materials.skinRoughness, subsurface: charAsset.materials.subsurface, rimStrength: charAsset.materials.rimStrength };
    const matCloth = { tex: 'knit', roughness: charAsset.materials.fabricRoughness, subsurface: 0.18, rimStrength: 0.30 };

    // Animal species shortcuts (Monkey, Dog, Cat, Lion, Cow, Bird, Ghost, Robot)
    const sp = charAsset.species;
    const isVeiled = traits.includes('veil_ghoonghat') || traits.includes('pleated_ghagra');

    // 1. Torso & Clothing (Hoodie / Sweater / Ghagra / Coat / Shirt)
    if (isVeiled) {
      const veilCol = Math3D.hexToRgb01(pal.veil || pal.top);
      const trimCol = Math3D.hexToRgb01(pal.trim || '#eab308');
      emitBonePart(drawList, skel.pelvis, [0, -0.52, 0], [0, 0, 0], [1.0, 0.92, 1.0], 'ghagraSkirt', top, matCloth);
      emitBonePart(drawList, skel.pelvis, [0, -0.49, 0], [0, 0, 0], [0.66, 0.05, 0.66], 'cylinder', trimCol, { roughness: 0.35, metallic: 0.65 });
      emitBonePart(drawList, skel.chest, [0, 0.02, 0], [0, 0, 0], [0.92 * bw, 0.96, 0.84], 'capsuleTorso', veilCol, matCloth);
    } else if (sp === 'ghost') {
      emitBonePart(drawList, skel.pelvis, [0, -0.42, 0], [0, 0, 0], [0.95, 1.05, 0.95], 'ghagraSkirt', top, { roughness: 0.7, emissive: Math3D.tintRgb(top, 0.25) });
    } else {
      // Lower pelvis / trouser hips
      emitBonePart(drawList, skel.pelvis, [0, -0.02, 0], [0, 0, 0], [0.34 * bw, 0.16, 0.28], 'sphere', bottom, matCloth);
      // Chest / Hoodie or Sweater body
      const topCol = traits.includes('doctor_coat') ? white : top;
      emitBonePart(drawList, skel.chest, [0, -0.02, 0], [0, 0, 0], [1.08 * bw, 0.98, 0.95], 'capsuleTorso', topCol, matCloth);

      if (traits.includes('hoodie') || charAsset.archetype === 'boy_hoodie') {
        // Kangaroo pocket on front of hoodie
        emitBonePart(drawList, skel.chest, [0, -0.14, 0.16], [0, 0, 0], [0.22 * bw, 0.12, 0.07], 'box', Math3D.tintRgb(top, 0.88), matCloth);
        // Sculpted hood collar around neck
        emitBonePart(drawList, skel.neck, [0, -0.03, -0.02], [0.18, 0, 0], [0.96, 0.96, 1.05], 'torus', Math3D.tintRgb(top, 0.92), matCloth);
        // White hoodie drawstrings bouncing dynamically!
        const sw = Math.sin(t * 10.0) * 0.08;
        const drawC = Math3D.hexToRgb01(pal.drawstring || '#f8fafc');
        emitBonePart(drawList, skel.chest, [-0.045, -0.02, 0.185], [-0.12, 0, sw], [0.022, 0.14, 0.022], 'cylinder', drawC, { roughness: 0.45 });
        emitBonePart(drawList, skel.chest, [0.045, -0.02, 0.185], [-0.12, 0, -sw], [0.022, 0.14, 0.022], 'cylinder', drawC, { roughness: 0.45 });
        emitBonePart(drawList, skel.chest, [-0.045 - sw * 0.08, -0.10, 0.195], [0, 0, 0], [0.032, 0.038, 0.032], 'sphereLo', drawC, { roughness: 0.4 });
        emitBonePart(drawList, skel.chest, [0.045 + sw * 0.08, -0.10, 0.195], [0, 0, 0], [0.032, 0.038, 0.032], 'sphereLo', drawC, { roughness: 0.4 });
      }
      if (traits.includes('collar') || traits.includes('tie') || traits.includes('suit_tie')) {
        const colC = Math3D.hexToRgb01(pal.collar || '#f8fafc');
        emitBonePart(drawList, skel.neck, [0, -0.02, 0.04], [0.22, 0, 0], [0.76, 0.72, 0.76], 'torus', colC, { roughness: 0.55 });
      }
      if (traits.includes('tie') || traits.includes('suit_tie')) {
        emitBonePart(drawList, skel.chest, [0, -0.04, 0.175], [0, 0, 0], [0.045, 0.18, 0.02], 'box', [0.86, 0.14, 0.14], { roughness: 0.5 });
      }
      if (sp !== 'human') {
        // Animal belly patch
        const belly = Math3D.hexToRgb01(pal.belly || pal.skin);
        emitBonePart(drawList, skel.chest, [0, -0.04, 0.12], [0, 0, 0], [0.20, 0.24, 0.12], 'sphere', belly, matCloth);
      }
    }

    // 2. Arms & Hands (Sleeves + Skin Hands)
    const sleeveC = traits.includes('doctor_coat') ? white : top;
    [[skel.shoulderL, skel.forearmL, skel.handL, -1], [skel.shoulderR, skel.forearmR, skel.handR, 1]].forEach(([sh, fa, hd, side]) => {
      emitBonePart(drawList, sh, [0, 0, 0], [0, 0, 0], [1.0, 0.92, 1.0], 'capsuleLimb', sleeveC, matCloth);
      emitBonePart(drawList, fa, [0, 0, 0], [0, 0, 0], [0.90, 0.88, 0.90], 'capsuleLimb', sleeveC, matCloth);
      emitBonePart(drawList, hd, [0, -0.02, 0.01], [0, 0, 0], [0.11, 0.10, 0.11], 'sphereLo', sp === 'robot' ? [0.22, 0.74, 0.97] : skin, matSkin);
      // Finger pad hint
      emitBonePart(drawList, hd, [side * 0.03, -0.04, 0.04], [0, 0, 0], [0.06, 0.07, 0.06], 'sphereLo', skin, matSkin);
    });

    // 3. Held Props (Metal Tray + 4 Steaming Kulhad Chai Cups, Wooden Stick, Lantern, etc.)
    const heldProp = String(opts.prop || '').toLowerCase();
    if (heldProp === 'chaitray' || heldProp === 'tray' || anim === 'runwithtray' || anim === 'holdtray') {
      const trayMetal = [0.76, 0.80, 0.86];
      const clay = [0.74, 0.40, 0.22];
      const chai = [0.88, 0.72, 0.48];
      emitBonePart(drawList, skel.handR, [0.06, 0.02, 0.10], [0.10, 0, -0.12], [0.36, 0.024, 0.36], 'cylinder', trayMetal, { roughness: 0.28, metallic: 0.82 });
      const cupOffs = [[-0.07, -0.05], [0.07, -0.05], [-0.06, 0.06], [0.06, 0.06]];
      cupOffs.forEach(([cx, cz], ci) => {
        const wobble = Math.sin(t * 14 + ci * 1.4) * 0.06;
        emitBonePart(drawList, skel.handR, [0.06 + cx, 0.03, 0.10 + cz], [wobble, 0, wobble], [1.0, 1.0, 1.0], 'kulhadCup', clay, { roughness: 0.78 });
        emitBonePart(drawList, skel.handR, [0.06 + cx, 0.11, 0.10 + cz], [0, 0, 0], [0.08, 0.02, 0.08], 'cylinder', chai, { roughness: 0.35 });
        // Rising steam puff FX
        const stPhase = (t * 0.9 + ci * 0.27) % 1.0;
        const steamPos = [
          skel.handR.worldMatrix[12] + 0.06 + cx,
          skel.handR.worldMatrix[13] + 0.18 + stPhase * 0.28,
          skel.handR.worldMatrix[14] + 0.10 + cz
        ];
        fxList.push({
          tex: 'mist',
          mode: 0.0,
          tint: [0.95, 0.96, 1.0, (1.0 - stPhase) * 0.38],
          scroll: [t * 0.1, -t * 0.2],
          model: Math3D.mat4TRS(steamPos, 0, 0, 0, [0.16 + stPhase * 0.12, 0.20 + stPhase * 0.15, 1])
        });
      });
    } else if (heldProp === 'stick' || anim === 'chase') {
      emitBonePart(drawList, skel.handR, [0.02, 0.18, 0.04], [0.35, 0, -0.25], [0.038, 0.56, 0.038], 'cylinder', [0.46, 0.26, 0.11], { roughness: 0.75 });
    } else if (heldProp === 'lantern' || traits.includes('lantern')) {
      emitBonePart(drawList, skel.handR, [0.0, -0.10, 0.06], [0, 0, 0], [0.10, 0.14, 0.10], 'cylinder', [0.98, 0.85, 0.38], { emissive: [1.0, 0.78, 0.30], roughness: 0.3 });
    }

    // 4. Legs & Detailed Red-White Sneakers (or Shoes)
    if (!isVeiled && sp !== 'ghost') {
      [[skel.hipL, skel.shinL, skel.footL], [skel.hipR, skel.shinR, skel.footR]].forEach(([hp, sh, ft]) => {
        emitBonePart(drawList, hp, [0, 0, 0], [0, 0, 0], [1.05, 0.92, 1.05], 'capsuleLeg', bottom, matCloth);
        emitBonePart(drawList, sh, [0, 0, 0], [0, 0, 0], [0.92, 0.92, 0.92], 'capsuleLeg', bottom, matCloth);
        // Shoe upper + thick white rubber sneaker sole + white toe cap!
        emitBonePart(drawList, ft, [0, -0.01, 0.05], [0, 0, 0], [0.13, 0.085, 0.21], 'box', shoe, { roughness: 0.55 });
        emitBonePart(drawList, ft, [0, -0.045, 0.05], [0, 0, 0], [0.14, 0.036, 0.225], 'box', sole, { roughness: 0.45 });
        if (traits.includes('sneakers') || charAsset.archetype === 'boy_hoodie') {
          emitBonePart(drawList, ft, [0, -0.005, 0.14], [0, 0, 0], [0.115, 0.055, 0.06], 'sphereLo', sole, { roughness: 0.45 });
          emitBonePart(drawList, ft, [0, 0.035, 0.06], [0.25, 0, 0], [0.075, 0.018, 0.075], 'box', sole, { roughness: 0.5 });
        }
      });
    }

    // 5. Neck & Oversized Sculpted Cartoon Head + Face Rig
    emitBonePart(drawList, skel.neck, [0, 0.04, 0], [0, 0, 0], [0.13, 0.16, 0.13], 'cylinder', skinShade, matSkin);
    const headMesh = charAsset.proportions.chubbiness >= 1.0 ? 'headChubby' : 'headSlim';
    // Create a scaled head proxy bone so facial features attach cleanly in head space
    const headRig = new BoneNode('headScaled', skel.head, { scale: [hs, hs, hs] });
    headRig.updateWorldMatrix(skel.head.worldMatrix);

    emitBonePart(drawList, headRig, [0, 0, 0], [0, 0, 0], [1, 1, 1], headMesh, sp === 'human' || sp === 'ghost' ? skin : top, matSkin);
    // Cute rounded ears
    emitBonePart(drawList, headRig, [-0.27, -0.01, 0.0], [0, 0, 0], [0.07, 0.095, 0.055], 'sphereLo', skinShade, matSkin);
    emitBonePart(drawList, headRig, [0.27, -0.01, 0.0], [0, 0, 0], [0.07, 0.095, 0.055], 'sphereLo', skinShade, matSkin);

    // Hair / Veil / Headwear
    const hairStyle = charAsset.face.hairStyle;
    if (hairStyle === 'veiled') {
      const veilC = Math3D.hexToRgb01(pal.veil || pal.top);
      emitBonePart(drawList, headRig, [0, 0.04, -0.04], [-0.15, 0, 0], [0.64, 0.62, 0.64], 'sphere', veilC, matCloth);
    } else if (hairStyle === 'balding_fringe') {
      // Bald top dome + dark hair wrap around sides & back
      emitBonePart(drawList, headRig, [-0.22, 0.04, -0.06], [0, 0, 0], [0.15, 0.16, 0.24], 'sphereLo', hair, { roughness: 0.85 });
      emitBonePart(drawList, headRig, [0.22, 0.04, -0.06], [0, 0, 0], [0.15, 0.16, 0.24], 'sphereLo', hair, { roughness: 0.85 });
      emitBonePart(drawList, headRig, [0, 0.05, -0.18], [0, 0, 0], [0.40, 0.20, 0.18], 'sphereLo', hair, { roughness: 0.85 });
    } else {
      emitBonePart(drawList, headRig, [0, 0.02, -0.01], [0, 0, 0], [1.0, 1.0, 1.0], 'hairCap', hair, { roughness: 0.78, rimStrength: 0.22 });
      if (hairStyle === 'bun') {
        emitBonePart(drawList, headRig, [0, 0.20, -0.24], [0, 0, 0], [0.18, 0.18, 0.18], 'sphereLo', hair, { roughness: 0.78 });
      } else if (hairStyle === 'long_hair') {
        emitBonePart(drawList, headRig, [0, -0.16, -0.18], [0, 0, 0], [0.48, 0.50, 0.22], 'capsuleTorso', hair, { roughness: 0.78 });
      }
    }

    // Small rounded nose
    emitBonePart(drawList, headRig, [0, -0.02, 0.275], [0, 0, 0], [0.055 * charAsset.face.noseSize, 0.048, 0.055], 'sphereLo', skinShade, matSkin);

    // Large Expressive Cartoon Eyes + Blinking + Emotion Brows
    const blink = (Math.sin(t * 2.1 + (charAsset.id.length * 1.7)) > 0.96) ? 0.18 : 1.0;
    const eyeScale = charAsset.face.eyeSize * (emotion === 'scared' || emotion === 'surprised' ? 1.16 : 1.0);
    const pupilScale = (emotion === 'scared' || emotion === 'surprised') ? 0.75 : 1.0;
    [-1, 1].forEach(side => {
      const ex = side * 0.095, ey = 0.045, ez = 0.225;
      // Eye white sclera
      emitBonePart(drawList, headRig, [ex, ey, ez], [0, 0, 0], [0.115 * eyeScale, 0.125 * eyeScale * blink, 0.075], 'sphereLo', white, { roughness: 0.12, rimStrength: 0.1 });
      // Brown iris
      emitBonePart(drawList, headRig, [ex, ey, ez + 0.032], [0, 0, 0], [0.058 * eyeScale, 0.064 * eyeScale * blink, 0.025], 'sphereLo', iris, { roughness: 0.15 });
      // Dark pupil
      emitBonePart(drawList, headRig, [ex, ey, ez + 0.041], [0, 0, 0], [0.030 * eyeScale * pupilScale, 0.034 * eyeScale * pupilScale * blink, 0.018], 'sphereLo', dark, { roughness: 0.08 });
      // Specular catchlight dot
      emitBonePart(drawList, headRig, [ex - 0.016, ey + 0.018, ez + 0.048], [0, 0, 0], [0.016, 0.016, 0.01], 'sphereLo', white, { emissive: [0.95, 0.95, 0.95], castShadow: false });

      // Thick expressive 3D eyebrows
      let browAngle = side * 0.10;
      let browY = ey + 0.085 * eyeScale;
      if (emotion === 'angry') { browAngle = -side * 0.42; browY -= 0.016; }
      else if (emotion === 'scared' || emotion === 'sad' || emotion === 'crying') { browAngle = side * 0.36; browY += 0.012; }
      else if (emotion === 'surprised' || emotion === 'happy') { browAngle = side * 0.16; browY += 0.016; }
      emitBonePart(drawList, headRig, [ex, browY, ez + 0.025], [0, 0, browAngle], [0.095, 0.026 * charAsset.face.browThickness, 0.035], 'box', hair, { roughness: 0.7 });

      // Glasses (round wire frames — perched on forehead when angry/panicked or over eyes!)
      if (traits.includes('glasses')) {
        const isUncle = charAsset.archetype === 'uncle_sweater';
        const gY = (isUncle && (emotion === 'angry' || anim === 'chase')) ? ey + 0.15 : ey;
        const gZ = (isUncle && (emotion === 'angry' || anim === 'chase')) ? ez - 0.02 : ez + 0.055;
        const gTilt = (isUncle && (emotion === 'angry' || anim === 'chase')) ? -0.45 : 0;
        emitBonePart(drawList, headRig, [ex, gY, gZ], [1.57 + gTilt, 0, 0], [0.22, 0.22, 0.22], 'torus', dark, { roughness: 0.25, metallic: 0.7 });
      }
    });

    // Bushy moustache (strictly above upper lip)
    if (traits.includes('moustache')) {
      emitBonePart(drawList, headRig, [-0.048, -0.058, 0.255], [0, 0, 0.18], [0.085, 0.036, 0.04], 'sphereLo', hair, { roughness: 0.85 });
      emitBonePart(drawList, headRig, [0.048, -0.058, 0.255], [0, 0, -0.18], [0.085, 0.036, 0.04], 'sphereLo', hair, { roughness: 0.85 });
    }

    // Articulated Mouth Cavity + Tongue + Upper Teeth + Emotion / Lip-sync
    let mW = 0.075, mH = 0.022, mZ = 0.242, mY = -0.112;
    if (emotion === 'scared' || emotion === 'angry' || emotion === 'crying') {
      mW = 0.125; mH = 0.105;
    } else if (emotion === 'surprised') {
      mW = 0.075; mH = 0.095;
    } else if (emotion === 'happy' || emotion === 'laughing') {
      mW = 0.12; mH = emotion === 'laughing' ? 0.085 : 0.045;
    }
    if (mouthOpen > 0.05) {
      mH = Math.max(mH, 0.025 + mouthOpen * 0.085);
      mW = Math.max(mW, 0.08 + mouthOpen * 0.035);
    }
    emitBonePart(drawList, headRig, [0, mY, mZ], [0, 0, 0], [mW, mH, 0.055], 'sphereLo', [0.28, 0.04, 0.06], { roughness: 0.5 });
    if (mH > 0.042) {
      // Pink tongue + upper white teeth row
      emitBonePart(drawList, headRig, [0, mY - mH * 0.24, mZ + 0.014], [0, 0, 0], [mW * 0.68, mH * 0.36, 0.035], 'sphereLo', [0.92, 0.42, 0.46], { roughness: 0.4 });
      emitBonePart(drawList, headRig, [0, mY + mH * 0.30, mZ + 0.016], [0, 0, 0], [mW * 0.72, 0.018, 0.02], 'box', white, { roughness: 0.2 });
    }

    // Sweat drops / Tears VFX for scared or crying expressions
    if (emotion === 'scared' || emotion === 'crying') {
      const dropOffsets = [[-0.22, 0.10, 0.18], [-0.24, -0.02, 0.19], [0.22, 0.08, 0.18], [-0.14, 0.01, 0.27]];
      dropOffsets.forEach(([dx, dy, dz], di) => {
        const dropFall = ((t * 1.4 + di * 0.31) % 1.0) * 0.05;
        const wx = headRig.worldMatrix[12] + dx * hs * scale;
        const wy = headRig.worldMatrix[13] + (dy - dropFall) * hs * scale;
        const wz = headRig.worldMatrix[14] + dz * hs * scale;
        fxList.push({
          tex: 'white',
          mode: 3.0,
          tint: [0.48, 0.86, 1.0, 0.92],
          model: Math3D.mat4TRS([wx, wy, wz], 0, 0, 0, [0.055 * scale, 0.075 * scale, 1])
        });
      });
    }
  }

  // =========================================================================
  // 4. CHARACTER 4-VIEW + 6-EXPRESSION REFERENCE SHEET RENDERER
  // =========================================================================
  function renderCharacterReferenceSheet(renderer, targetCtx, charDef, width = 720, height = 480) {
    if (!renderer || !targetCtx) return;
    const asset = CharacterRegistry.getOrCreate(charDef);
    const views = [
      { label: 'Front', yaw: 0, emotion: 'neutral' },
      { label: '3/4 View', yaw: 0.65, emotion: 'happy' },
      { label: 'Side', yaw: 1.57, emotion: 'surprised' },
      { label: 'Back', yaw: Math.PI, emotion: 'neutral' }
    ];
    const exprs = ['neutral', 'happy', 'sad', 'angry', 'scared', 'surprised'];
    const cw = Math.floor(width / 4), ch = Math.floor(height * 0.56);
    targetCtx.fillStyle = '#0f172a';
    targetCtx.fillRect(0, 0, width, height);

    const tile = document.createElement('canvas');
    tile.width = cw; tile.height = ch;
    views.forEach((v, idx) => {
      const dl = [], fx = [];
      renderCharacter3D(dl, fx, asset, { pos: [0, 0, 0], yaw: v.yaw, emotion: v.emotion, scale: 1.0 }, 0.2);
      renderer.renderFrame(tile, {
        width: cw, height: ch,
        camera: { eye: [0, 1.05, 2.75], target: [0, 0.85, 0], fovDeg: 36 },
        lighting: { skyColor: '#1e293b', groundColor: '#0f172a', sunDir: [0.4, 0.9, 0.8], sunColor: [1.4, 1.35, 1.25], fogDensity: 0.0 },
        drawList: dl, fxList: fx
      });
      targetCtx.drawImage(tile, idx * cw, 0);
      targetCtx.fillStyle = '#f8fafc';
      targetCtx.font = '700 13px "Segoe UI", sans-serif';
      targetCtx.fillText(v.label, idx * cw + 10, 20);
    });

    const ew = Math.floor(width / 6), eh = height - ch;
    tile.width = ew; tile.height = eh;
    exprs.forEach((em, idx) => {
      const dl = [], fx = [];
      renderCharacter3D(dl, fx, asset, { pos: [0, 0, 0], yaw: 0.15, emotion: em, scale: 1.0 }, 0.35);
      renderer.renderFrame(tile, {
        width: ew, height: eh,
        camera: { eye: [0, 1.22, 1.25], target: [0, 1.15, 0], fovDeg: 34 },
        lighting: { skyColor: '#172554', groundColor: '#0f172a', sunDir: [0.3, 0.8, 0.9], sunColor: [1.4, 1.35, 1.25], fogDensity: 0.0 },
        drawList: dl, fxList: fx
      });
      targetCtx.drawImage(tile, idx * ew, ch);
      targetCtx.fillStyle = '#facc15';
      targetCtx.font = '700 11px "Segoe UI", sans-serif';
      targetCtx.fillText(em.toUpperCase(), idx * ew + 8, ch + 18);
    });
  }

  return {
    DEFAULT_HERO_BOY,
    DEFAULT_UNCLE,
    CharacterRegistry,
    normalizeCharacterProfile,
    createSkeleton,
    applyAnimationClip,
    renderCharacter3D,
    renderCharacterReferenceSheet
  };
});
