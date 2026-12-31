/**
 * Zuppo Volumetric Cartoon Visual Engine (Extracted & Generalized from User Studio v4)
 * Provides the exact sculpted characters (Chai Boy with sneakers/hoodie/kulhad tray,
 * Uncle with green sweater/muffler/glasses/moustache, 12 luggage passengers),
 * FK walk/run kinematics, dynamic cast shadows, metro/railway station, street/tea stall,
 * park, room, and night forest environments across 16:9, 9:16, 1:1, and 4:5 aspect ratios.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.MetroCartoon = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const W = 1280;
  const H = 720;

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function smoothstep(e0, e1, x) {
    const t = clamp((x - e0) / ((e1 - e0) || 1), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function roundRect(c, x, y, w, hh, r) {
    const rr = Math.min(r, Math.abs(w) / 2, Math.abs(hh) / 2);
    c.beginPath();
    c.moveTo(x + rr, y);
    c.arcTo(x + w, y, x + w, y + hh, rr);
    c.arcTo(x + w, y + hh, x, y + hh, rr);
    c.arcTo(x, y + hh, x, y, rr);
    c.arcTo(x, y, x + w, y, rr);
    c.closePath();
  }

  function hexToRgb(hex) {
    const s = String(hex || '').trim().replace(/^#/, '');
    if (s.length === 3) {
      return [parseInt(s[0] + s[0], 16) || 0, parseInt(s[1] + s[1], 16) || 0, parseInt(s[2] + s[2], 16) || 0];
    }
    if (s.length >= 6) {
      return [parseInt(s.slice(0, 2), 16) || 0, parseInt(s.slice(2, 4), 16) || 0, parseInt(s.slice(4, 6), 16) || 0];
    }
    return [29, 78, 216];
  }

  function rgbToHex(r, g, b) {
    const c = v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
    return `#${c(r)}${c(g)}${c(b)}`;
  }

  function shadeHex(hex, mul, add = 0) {
    const [r, g, b] = hexToRgb(hex);
    return rgbToHex(r * mul + add, g * mul + add, b * mul + add);
  }

  function make4StopPalette(baseHex, defaultSet) {
    if (!baseHex || !/^#[0-9a-f]{3,6}$/i.test(String(baseHex).trim())) return defaultSet;
    const hex = String(baseHex).trim();
    return [
      shadeHex(hex, 1.15, 38),
      hex,
      shadeHex(hex, 0.72, 0),
      shadeHex(hex, 0.45, 0)
    ];
  }

  const DEFAULT_HOODIE_PAL = ['#60a5fa', '#1d4ed8', '#1e3a8a', '#0f2557'];
  const DEFAULT_SWEATER_PAL = ['#34d399', '#059669', '#065f46', '#043b2c'];

  // =========================================================================
  // HUMAN WALK & RUN KINEMATICS (RIGHT-FACING +X + SOLE GROUND LOCKING)
  // =========================================================================
  const WALK_RIGHT_POSES = [
    [28,  6, -16],
    [18, 16,  -2],
    [ 0,  6,   0],
    [-16, 8,  16],
    [-26, 26, 28],
    [-10, 52, 18],
    [14, 44,   4],
    [28, 16, -10]
  ];

  const RUN_RIGHT_POSES = [
    [36, 12, -18],
    [20, 24,  -2],
    [-4, 12,   2],
    [-26, 12, 28],
    [-36, 40, 38],
    [-14, 74, 24],
    [20, 62,   0],
    [38, 22, -14]
  ];

  function sampleGait(table, phase01) {
    const w = ((phase01 % 1) + 1) % 1;
    const n = table.length;
    const pos = w * n;
    const i0 = Math.floor(pos) % n;
    const i1 = (i0 + 1) % n;
    const rawT = pos - Math.floor(pos);
    const t = (1 - Math.cos(rawT * Math.PI)) * 0.5;
    return {
      thigh: lerp(table[i0][0], table[i1][0], t),
      knee:  lerp(table[i0][1], table[i1][1], t),
      footC: lerp(table[i0][2], table[i1][2], t)
    };
  }

  function solveLegRightFK(L1, L2, thighDeg, kneeDeg, footCanvasDeg, scale) {
    const tR = thighDeg * Math.PI / 180;
    const sR = (thighDeg - kneeDeg) * Math.PI / 180;
    const fR = footCanvasDeg * Math.PI / 180;

    const kx = L1 * Math.sin(tR);
    const ky = L1 * Math.cos(tR);
    const ax = kx + L2 * Math.sin(sR);
    const ay = ky + L2 * Math.cos(sR);

    const cosF = Math.cos(fR);
    const sinF = Math.sin(fR);
    const pts = [
      [-23 * scale, 18.2 * scale],
      [-5 * scale, 18.8 * scale],
      [19 * scale, 18.8 * scale],
      [41 * scale, 14.5 * scale]
    ];
    let maxY = -Infinity;
    let minX = Infinity;
    let maxX = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const px = pts[i][0];
      const py = pts[i][1];
      const wx = ax + px * cosF - py * sinF;
      const wy = ay + px * sinF + py * cosF;
      if (wy > maxY) maxY = wy;
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
    }
    const cThigh = -tR;
    const cShin = kneeDeg * Math.PI / 180;
    const cAnkle = fR - (cThigh + cShin);
    return {
      kx, ky, ax, ay,
      soleBottomY: maxY,
      footMidX: (minX + maxX) * 0.5,
      cThigh, cShin, cAnkle
    };
  }

  const PASSENGERS = [
    { id: 0,  baseX: 90,   y: 546, scale: 0.63, dir:  1, speed: 58, shirt: '#e11d48', pants: '#1e293b', skin: '#d88e5a', hair: '#111827', luggage: 'trolley',  lugColor: '#0284c7', phase: 0.10, ethnic: true },
    { id: 1,  baseX: 280,  y: 554, scale: 0.66, dir: -1, speed: 66, shirt: '#7c3aed', pants: '#334155', skin: '#b97143', hair: '#0f172a', luggage: 'backpack', lugColor: '#374151', phase: 0.40, ethnic: false },
    { id: 2,  baseX: 485,  y: 547, scale: 0.64, dir:  1, speed: 0,  shirt: '#0f766e', pants: '#1f2937', skin: '#e4a06d', hair: '#18181b', luggage: 'phone',    lugColor: '#b91c1c', phase: 0.20, ethnic: false },
    { id: 3,  baseX: 690,  y: 543, scale: 0.62, dir: -1, speed: 52, shirt: '#d97706', pants: '#475569', skin: '#cf824f', hair: '#111827', luggage: 'duffel',   lugColor: '#1e3a8a', phase: 0.70, ethnic: true },
    { id: 4,  baseX: 905,  y: 550, scale: 0.64, dir:  1, speed: 62, shirt: '#2563eb', pants: '#0f172a', skin: '#dd9560', hair: '#09090b', luggage: 'trolley',  lugColor: '#dc2626', phase: 0.55, ethnic: false },
    { id: 5,  baseX: 1125, y: 544, scale: 0.63, dir: -1, speed: 70, shirt: '#059669', pants: '#1e293b', skin: '#c47846', hair: '#171717', luggage: 'box',      lugColor: '#b47b44', phase: 0.85, ethnic: false },
    { id: 6,  baseX: 190,  y: 574, scale: 0.73, dir:  1, speed: 74, shirt: '#0284c7', pants: '#1e293b', skin: '#e29e6c', hair: '#111827', luggage: 'duffel',   lugColor: '#991b1b', phase: 0.30, ethnic: false },
    { id: 7,  baseX: 410,  y: 580, scale: 0.75, dir: -1, speed: 60, shirt: '#c026d3', pants: '#312e81', skin: '#cc804c', hair: '#09090b', luggage: 'tote',     lugColor: '#f59e0b', phase: 0.62, ethnic: true },
    { id: 8,  baseX: 1035, y: 571, scale: 0.72, dir:  1, speed: 0,  shirt: '#334155', pants: '#0f172a', skin: '#de9662', hair: '#18181b', luggage: 'phone',    lugColor: '#0f766e', phase: 0.00, ethnic: false },
    { id: 9,  baseX: 1220, y: 578, scale: 0.74, dir: -1, speed: 68, shirt: '#ea580c', pants: '#334155', skin: '#bc7240', hair: '#111827', luggage: 'trolley',  lugColor: '#374151', phase: 0.15, ethnic: false },
    { id: 10, baseX: 1385, y: 553, scale: 0.65, dir: -1, speed: 62, shirt: '#4f46e5', pants: '#1e293b', skin: '#e09a68', hair: '#0f172a', luggage: 'backpack', lugColor: '#047857', phase: 0.48, ethnic: false },
    { id: 11, baseX: 1530, y: 572, scale: 0.72, dir:  1, speed: 56, shirt: '#b91c1c', pants: '#1e293b', skin: '#d18653', hair: '#171717', luggage: 'trolley',  lugColor: '#ca8a04', phase: 0.77, ethnic: true }
  ];

  // =========================================================================
  // SCULPTED PROPS & FOOTWEAR
  // =========================================================================
  function drawHumanSneakerRight(c, isBack, shoeHex) {
    const s = isBack ? 0.93 : 1.0;
    const shoePal = make4StopPalette(shoeHex || '#dc2626', ['#f43f5e', '#dc2626', '#9f1239', '#881337']);
    c.save();
    c.scale(s, s);

    // Ribbed crew athletic sock
    c.fillStyle = isBack ? '#cbd5e1' : '#f8fafc';
    c.beginPath();
    c.moveTo(-11, -14); c.lineTo(10, -14); c.lineTo(11, 2); c.lineTo(-12, 2); c.closePath();
    c.fill();
    c.strokeStyle = isBack ? '#64748b' : shoePal[1];
    c.lineWidth = 2.2;
    c.beginPath(); c.moveTo(-11.5, -8.5); c.lineTo(10.5, -8.5); c.stroke();
    c.strokeStyle = isBack ? '#475569' : '#2563eb';
    c.lineWidth = 1.8;
    c.beginPath(); c.moveTo(-11.7, -4.5); c.lineTo(10.7, -4.5); c.stroke();

    c.fillStyle = isBack ? '#1e293b' : '#334155';
    c.beginPath(); c.ellipse(-2, -1.5, 11.5, 4.2, 0, 0, Math.PI * 2); c.fill();

    // Outsole
    c.fillStyle = isBack ? '#0f172a' : '#1e293b';
    c.beginPath();
    c.moveTo(-26, 13);
    c.bezierCurveTo(-26.5, 17, -21, 19.2, -14, 19.2);
    c.lineTo(18, 19.2);
    c.bezierCurveTo(31, 19.2, 41.5, 17, 43.2, 12.2);
    c.closePath();
    c.fill();

    c.strokeStyle = '#64748b'; c.lineWidth = 1.25; c.lineCap = 'round';
    [-19, -11, 4, 14, 24, 33].forEach((gx) => {
      c.beginPath(); c.moveTo(gx, 17.5); c.lineTo(gx + 1.2, 19.1); c.stroke();
    });

    // EVA foam midsole
    const midGrad = c.createLinearGradient(0, 8, 0, 16);
    midGrad.addColorStop(0, isBack ? '#e2e8f0' : '#ffffff');
    midGrad.addColorStop(0.65, isBack ? '#cbd5e1' : '#e2e8f0');
    midGrad.addColorStop(1, isBack ? '#64748b' : '#94a3b8');
    c.fillStyle = midGrad;
    c.beginPath();
    c.moveTo(-26, 8.2);
    c.bezierCurveTo(-27, 11.2, -26.5, 13.8, -24.8, 14.8);
    c.bezierCurveTo(-15, 16.2, -2, 15.2, 10, 15.8);
    c.bezierCurveTo(22, 16.5, 34, 15.6, 43, 12.4);
    c.lineTo(43, 10.6);
    c.bezierCurveTo(33, 9.6, 20, 9.8, 4, 10.2);
    c.bezierCurveTo(-10, 10.2, -19, 8.5, -26, 8.2);
    c.closePath();
    c.fill();

    // Heel tab
    c.strokeStyle = isBack ? shoePal[2] : '#f8fafc'; c.lineWidth = 2.2;
    c.beginPath(); c.moveTo(-18.5, -4.5); c.bezierCurveTo(-23.5, -6.5, -24.5, -3, -21.5, 0.5); c.stroke();
    c.fillStyle = isBack ? '#94a3b8' : '#e2e8f0';
    c.beginPath(); c.moveTo(-13, 8.8); c.lineTo(-25.5, 8); c.lineTo(-24, 2.5); c.lineTo(-14, 5.2); c.closePath(); c.fill();

    // Sneaker upper
    const uGrad = c.createLinearGradient(0, -6, 0, 12);
    if (isBack) {
      uGrad.addColorStop(0, shoePal[2]); uGrad.addColorStop(0.55, shoePal[3]); uGrad.addColorStop(1, '#450a18');
    } else {
      uGrad.addColorStop(0, shoePal[0]); uGrad.addColorStop(0.45, shoePal[1]); uGrad.addColorStop(1, shoePal[3]);
    }
    c.fillStyle = uGrad;
    c.beginPath();
    c.moveTo(-24.8, 8.4);
    c.bezierCurveTo(-24.6, 2.5, -21.5, -3.5, -17, -4.6);
    c.bezierCurveTo(-13.2, -5.4, -10.5, -1.4, -6.2, -0.5);
    c.bezierCurveTo(-2.5, 0.2, 1.5, -1.5, 4.8, -4.8);
    c.lineTo(10.5, -6.2);
    c.bezierCurveTo(12.5, -6.5, 13.8, -4.8, 13.5, -2.5);
    c.bezierCurveTo(17.5, 0.5, 23.5, 3.2, 30.2, 4.4);
    c.bezierCurveTo(39, 5.8, 43.8, 8.2, 43.5, 11.4);
    c.bezierCurveTo(31, 10.6, 15, 10.8, -4, 10.8);
    c.bezierCurveTo(-15, 10.4, -22, 9.6, -24.8, 8.4);
    c.closePath();
    c.fill();

    c.strokeStyle = isBack ? '#94a3b8' : '#f8fafc'; c.lineWidth = 1.9;
    c.beginPath();
    c.moveTo(-17, -4.1);
    c.bezierCurveTo(-13, -4.4, -10, -0.8, -6.2, 0);
    c.bezierCurveTo(-2.5, 0.6, 1.2, -0.8, 4.4, -4);
    c.stroke();

    c.fillStyle = isBack ? shoePal[2] : shoePal[1];
    c.beginPath();
    c.moveTo(13.2, -3.5);
    c.bezierCurveTo(13.8, -6.5, 11, -7.8, 8, -6.8);
    c.bezierCurveTo(5.4, -5.8, 4.8, -3.5, 5.8, -1.5);
    c.closePath();
    c.fill();

    // Toe cap & stripe
    c.fillStyle = isBack ? '#cbd5e1' : '#f1f5f9';
    c.beginPath();
    c.moveTo(43.5, 11.4);
    c.bezierCurveTo(43.4, 8.8, 39.8, 6.9, 34.4, 6.5);
    c.bezierCurveTo(32, 8.9, 31.2, 10.6, 31.6, 11.2);
    c.closePath();
    c.fill();

    c.fillStyle = isBack ? '#e2e8f0' : '#ffffff';
    c.beginPath();
    c.moveTo(22, 8.2);
    c.bezierCurveTo(10, 7.6, -5, 4.4, -21, 0.8);
    c.bezierCurveTo(-11, 5.6, 3, 9.6, 16.5, 10.1);
    c.closePath();
    c.fill();

    c.strokeStyle = '#ffffff'; c.lineWidth = 1.9;
    c.beginPath();
    c.moveTo(10, -3.2); c.lineTo(7.8, -1.8);
    c.moveTo(13.2, -1.2); c.lineTo(10.8, 0.4);
    c.moveTo(16.6, 0.8); c.lineTo(13.8, 2.2);
    c.moveTo(19.8, 2.5); c.lineTo(17.2, 3.8);
    c.stroke();
    c.lineWidth = 1.4;
    c.beginPath();
    c.moveTo(10.2, -3.8);
    c.bezierCurveTo(14.5, -8.5, 18.2, -4.8, 11.2, -3.1);
    c.stroke();

    c.restore();
  }

  function drawLeatherShoeLeft(c, isBack) {
    c.save();
    if (isBack) c.scale(0.95, 0.95);
    c.fillStyle = '#1e293b';
    c.fillRect(-7, -12, 16, 12);
    c.fillStyle = '#0f0a07';
    c.beginPath();
    c.moveTo(-27, 9);
    c.quadraticCurveTo(-18, 11.8, 5, 10.8);
    c.lineTo(11, 10.8); c.lineTo(11, 12.6);
    c.lineTo(24, 12.6); c.lineTo(25, 9);
    c.closePath(); c.fill();
    const lGrad = c.createLinearGradient(0, -4, 0, 10);
    if (isBack) {
      lGrad.addColorStop(0, '#69361a'); lGrad.addColorStop(0.55, '#3f1c0a'); lGrad.addColorStop(1, '#1e0b03');
    } else {
      lGrad.addColorStop(0, '#8c4e2a'); lGrad.addColorStop(0.5, '#5c2d13'); lGrad.addColorStop(1, '#2c1306');
    }
    c.fillStyle = lGrad;
    c.beginPath();
    c.moveTo(24.5, 9);
    c.bezierCurveTo(24.2, 2.5, 21, -3, 15.8, -3.6);
    c.bezierCurveTo(11.5, -4, 9, 0, 3, 0);
    c.bezierCurveTo(-1, 0, -5, -3, -8.5, -1.5);
    c.bezierCurveTo(-14, 1.5, -21, 3, -25.5, 5.2);
    c.bezierCurveTo(-28.5, 6.4, -28.5, 8.2, -27, 9);
    c.closePath(); c.fill();
    c.fillStyle = isBack ? 'rgba(253,230,200,0.24)' : 'rgba(253,230,200,0.42)';
    c.beginPath(); c.ellipse(-17, 5.4, 5.4, 1.8, -0.25, 0, Math.PI * 2); c.fill();
    c.restore();
  }

  function drawKulhad(c, cx, cy, scale, tiltRad, withShadow, chaiSloshX) {
    c.save();
    c.translate(cx, cy);
    c.rotate(tiltRad || 0);
    c.scale(scale, scale);

    if (withShadow) {
      c.fillStyle = 'rgba(15, 23, 42, 0.48)';
      c.beginPath(); c.ellipse(1.5, 19.5, 13.5, 4.4, 0, 0, Math.PI * 2); c.fill();
    }
    const kGrad = c.createLinearGradient(-15, 0, 15, 0);
    kGrad.addColorStop(0, '#eb9260');
    kGrad.addColorStop(0.35, '#c96231');
    kGrad.addColorStop(0.82, '#8c3716');
    kGrad.addColorStop(1, '#5c210b');
    c.fillStyle = kGrad;
    c.beginPath();
    c.moveTo(-15.5, -19.5);
    c.lineTo(15.5, -19.5);
    c.lineTo(11.4, 17);
    c.quadraticCurveTo(0, 22.8, -11.4, 17);
    c.closePath();
    c.fill();

    c.strokeStyle = 'rgba(124,45,18,0.45)'; c.lineWidth = 1.1;
    c.beginPath(); c.moveTo(-14.6, -12.5); c.quadraticCurveTo(0, -9.5, 14.6, -12.5); c.stroke();
    c.strokeStyle = 'rgba(245,176,133,0.35)';
    c.beginPath(); c.moveTo(-14, -7.5); c.quadraticCurveTo(0, -4.8, 14, -7.5); c.stroke();

    c.strokeStyle = 'rgba(254,243,199,0.85)'; c.lineWidth = 1.65; c.lineCap = 'round';
    c.beginPath();
    c.moveTo(-13, 0);
    c.quadraticCurveTo(-9.2, 5.2, -5.8, 0.4);
    c.quadraticCurveTo(-2.2, 5.2, 0.6, 0.8);
    c.quadraticCurveTo(3.8, 5.2, 7.2, 0.4);
    c.quadraticCurveTo(10.5, 4.8, 13.1, 0);
    c.stroke();

    c.fillStyle = '#a6441e';
    c.beginPath(); c.ellipse(0, -19.5, 15.8, 5.3, 0, 0, Math.PI * 2); c.fill();

    const sl = chaiSloshX || 0;
    const chGrad = c.createLinearGradient(0, -24, 0, -15);
    chGrad.addColorStop(0, '#fff0cb');
    chGrad.addColorStop(0.55, '#eab875');
    chGrad.addColorStop(1, '#c98842');
    c.fillStyle = chGrad;
    c.beginPath(); c.ellipse(sl * 0.25, -19.8, 13.6, 4.2, sl * 0.03, 0, Math.PI * 2); c.fill();

    c.fillStyle = 'rgba(255,253,245,0.62)';
    c.beginPath(); c.ellipse(-3 + sl * 0.2, -20.5, 4.5, 1.5, 0, 0, Math.PI * 2); c.fill();
    c.restore();
  }

  // =========================================================================
  // CROWD PASSENGERS
  // =========================================================================
  function drawPassenger(c, p, worldX, t, isMovingFast, showShadows = true) {
    const px = p.baseX - worldX + (p.dir * p.speed * t);
    const span = 1680;
    const drawX = ((px + 180) % span + span) % span - 180;
    const sc = p.scale;
    const footY = p.y;
    const walking = p.speed > 0;
    const ph = walking ? ((t * (p.speed / 58) + p.phase) % 1) : 0;
    const legSwing = walking ? Math.sin(ph * Math.PI * 2) * 0.36 : 0;
    const bob = walking ? Math.abs(Math.cos(ph * Math.PI * 2)) * 3.5 : 0;

    c.save();
    c.translate(drawX, footY);
    c.scale(sc * p.dir, sc);

    if (showShadows) {
      c.fillStyle = 'rgba(5, 12, 28, 0.36)';
      c.beginPath(); c.ellipse(0, 2, 24, 5.5, 0, 0, Math.PI * 2); c.fill();
      if (p.luggage === 'trolley' || p.luggage === 'phone') {
        c.beginPath(); c.ellipse(p.luggage === 'trolley' ? -44 : 26, 2, 18, 4.5, 0, 0, Math.PI * 2); c.fill();
      }
    }

    if (p.luggage === 'trolley') {
      const wheelSpin = t * p.speed * 0.12;
      c.save();
      c.translate(-44, -2);
      c.strokeStyle = '#334155'; c.lineWidth = 3.2;
      c.beginPath(); c.moveTo(8, -56); c.lineTo(28, -78); c.stroke();
      c.fillStyle = p.lugColor;
      roundRect(c, -16, -58, 32, 50, 5); c.fill();
      c.fillStyle = 'rgba(255,255,255,0.22)';
      c.fillRect(-11, -50, 22, 3); c.fillRect(-11, -38, 22, 3); c.fillRect(-11, -26, 22, 3);
      [-10, 10].forEach((wx) => {
        c.fillStyle = '#0f172a';
        c.beginPath(); c.arc(wx, -3, 4.6, 0, Math.PI * 2); c.fill();
        c.strokeStyle = '#94a3b8'; c.lineWidth = 1.2;
        c.beginPath(); c.moveTo(wx, -3); c.lineTo(wx + Math.cos(wheelSpin) * 3, -3 + Math.sin(wheelSpin) * 3); c.stroke();
      });
      c.restore();
    }

    c.translate(0, -bob);

    c.save();
    c.translate(-4, -56);
    c.rotate(legSwing);
    c.fillStyle = '#111827';
    roundRect(c, -7, 0, 14, 52, 6); c.fill();
    c.fillStyle = '#0f172a';
    c.beginPath(); c.ellipse(5, 53, 12, 4.8, 0, 0, Math.PI * 2); c.fill();
    c.restore();

    if (p.luggage === 'backpack') {
      c.fillStyle = p.lugColor;
      roundRect(c, -26, -112, 20, 42, 7); c.fill();
      c.fillStyle = 'rgba(255,255,255,0.22)';
      roundRect(c, -24, -92, 13, 16, 4); c.fill();
    }

    c.save();
    c.translate(4, -56);
    c.rotate(-legSwing);
    c.fillStyle = p.pants;
    roundRect(c, -7.5, 0, 15, 52, 6.5); c.fill();
    c.fillStyle = '#1e293b';
    c.beginPath(); c.ellipse(6, 53, 12.5, 5, 0, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#e2e8f0';
    c.fillRect(-5, 55, 22, 2.2);
    c.restore();

    c.save();
    c.translate(-6, -108);
    c.rotate(p.luggage === 'trolley' ? 0.45 : (p.luggage === 'box' ? -0.85 : -legSwing * 0.9));
    c.fillStyle = p.shirt;
    roundRect(c, -6, 0, 12, 38, 6); c.fill();
    c.fillStyle = p.skin;
    c.beginPath(); c.arc(0, 40, 5.5, 0, Math.PI * 2); c.fill();
    c.restore();

    c.fillStyle = p.shirt;
    if (p.ethnic) {
      c.beginPath();
      c.moveTo(-16, -114); c.lineTo(16, -114); c.lineTo(22, -46); c.lineTo(-22, -46);
      c.closePath(); c.fill();
      c.strokeStyle = 'rgba(255,251,235,0.72)'; c.lineWidth = 4.5;
      c.beginPath(); c.moveTo(-13, -112); c.lineTo(16, -68); c.stroke();
    } else {
      roundRect(c, -17, -114, 34, 62, 10); c.fill();
    }

    if (p.luggage === 'duffel') {
      c.fillStyle = p.lugColor;
      roundRect(c, -6, -78, 36, 22, 9); c.fill();
      c.strokeStyle = '#0f172a'; c.lineWidth = 2.6;
      c.beginPath(); c.moveTo(4, -78); c.quadraticCurveTo(12, -92, 20, -78); c.stroke();
    } else if (p.luggage === 'tote') {
      c.fillStyle = p.lugColor;
      c.beginPath(); c.moveTo(4, -78); c.lineTo(28, -78); c.lineTo(31, -48); c.lineTo(1, -48); c.closePath(); c.fill();
      c.strokeStyle = '#1e293b'; c.lineWidth = 2;
      c.beginPath(); c.moveTo(10, -78); c.quadraticCurveTo(16, -90, 22, -78); c.stroke();
    } else if (p.luggage === 'box') {
      c.fillStyle = p.lugColor;
      roundRect(c, 6, -104, 34, 28, 3); c.fill();
      c.fillStyle = '#e5c195';
      c.fillRect(6, -92, 34, 5);
    } else if (p.luggage === 'phone') {
      c.fillStyle = p.lugColor;
      roundRect(c, 16, -42, 24, 38, 4); c.fill();
      c.fillStyle = '#0f172a';
      c.fillRect(20, -4, 4.5, 4.5); c.fillRect(32, -4, 4.5, 4.5);
    }

    c.save();
    c.translate(8, -108);
    c.rotate(p.luggage === 'phone' ? -0.75 : (p.luggage === 'box' ? -0.95 : legSwing * 0.9));
    c.fillStyle = p.shirt;
    roundRect(c, -6, 0, 12, 38, 6); c.fill();
    c.fillStyle = p.skin;
    c.beginPath(); c.arc(0, 40, 5.5, 0, Math.PI * 2); c.fill();
    if (p.luggage === 'phone') {
      c.fillStyle = '#1e293b'; roundRect(c, -4, 38, 10, 15, 2); c.fill();
      c.fillStyle = '#7dd3fc'; c.fillRect(-2.5, 40, 7, 11);
    }
    c.restore();

    c.fillStyle = p.skin;
    c.beginPath(); c.arc(0, -132, 16.5, 0, Math.PI * 2); c.fill();
    c.fillStyle = p.hair;
    c.beginPath(); c.arc(-1, -135, 16.8, Math.PI * 0.95, Math.PI * 2.08); c.closePath(); c.fill();
    c.fillStyle = '#0f172a';
    c.beginPath(); c.arc(8, -132, 2.1, 0, Math.PI * 2); c.fill();

    if (isMovingFast) {
      c.strokeStyle = 'rgba(226, 232, 240, 0.25)'; c.lineWidth = 2;
      c.beginPath(); c.moveTo(-28, -95); c.lineTo(-56, -95); c.moveTo(-22, -60); c.lineTo(-48, -60); c.stroke();
    }
    c.restore();
  }

  // =========================================================================
  // STATION TOP, METRO COACH, UNCLE & CHAI BOY (VOLUMETRIC GRAPHICS)
  // =========================================================================
  function drawStationTopAndLights(c, worldX, speedNorm, stationName = 'NEW DELHI') {
    const ceilGrad = c.createLinearGradient(0, 0, 0, 148);
    ceilGrad.addColorStop(0, '#091224');
    ceilGrad.addColorStop(0.7, '#162544');
    ceilGrad.addColorStop(1, '#25395f');
    c.fillStyle = ceilGrad;
    c.fillRect(0, 0, W, 148);

    const beamSpacing = 320;
    const beamOff = -((worldX * 0.92) % beamSpacing + beamSpacing) % beamSpacing;
    for (let bx = beamOff - beamSpacing; bx < W + beamSpacing; bx += beamSpacing) {
      c.fillStyle = '#0e1930';
      c.fillRect(bx, 0, 22, 148);
      c.fillStyle = 'rgba(148, 163, 184, 0.2)';
      c.fillRect(bx + 22, 0, 3, 148);

      const lx = bx + 160;
      const glow = c.createRadialGradient(lx, 126, 8, lx, 126, 175);
      glow.addColorStop(0, 'rgba(255, 247, 194, 0.52)');
      glow.addColorStop(0.4, 'rgba(251, 191, 36, 0.14)');
      glow.addColorStop(1, 'rgba(251, 191, 36, 0)');
      c.fillStyle = glow;
      c.beginPath(); c.arc(lx, 126, 175, 0, Math.PI * 2); c.fill();

      c.fillStyle = '#334155';
      c.fillRect(lx - 58, 108, 116, 10);
      c.fillStyle = '#fef9c3';
      c.fillRect(lx - 52, 114, 104, 5);
    }

    const signSpacing = 680;
    const signOff = -((worldX * 0.96) % signSpacing + signSpacing) % signSpacing;
    const stName = String(stationName || 'NEW DELHI').toUpperCase();
    for (let sx = signOff - signSpacing + 220; sx < W + signSpacing; sx += signSpacing) {
      c.fillStyle = '#334155';
      c.fillRect(sx + 26, 0, 5, 42);
      c.fillRect(sx + 234, 0, 5, 42);
      c.fillStyle = '#0f2d7a';
      roundRect(c, sx, 38, 266, 56, 8); c.fill();
      c.strokeStyle = '#93c5fd'; c.lineWidth = 2; c.stroke();
      c.fillStyle = '#facc15';
      c.fillRect(sx + 2, 83, 262, 9);
      c.fillStyle = '#ffffff';
      c.font = '800 18px "Segoe UI", sans-serif';
      c.textAlign = 'center';
      c.fillText(stName, sx + 133, 62);
      c.fillStyle = '#e0f2fe';
      c.font = '700 11px "Segoe UI", sans-serif';
      c.fillText('PLATFORM 2   •   EXIT ←', sx + 133, 77);
    }

    c.strokeStyle = 'rgba(203, 213, 225, 0.35)'; c.lineWidth = 2;
    c.beginPath(); c.moveTo(0, 128); c.lineTo(W, 128); c.stroke();

    if (speedNorm > 0.15) {
      c.save();
      c.globalAlpha = speedNorm * 0.45;
      c.strokeStyle = '#bae6fd'; c.lineWidth = 2;
      for (let i = 0; i < 6; i++) {
        const y = 26 + i * 21;
        const sx = ((i * 290 - worldX * 1.4) % (W + 260) + W + 260) % (W + 260) - 130;
        c.beginPath(); c.moveTo(sx, y); c.lineTo(sx - 90 - speedNorm * 80, y); c.stroke();
      }
      c.restore();
    }
  }

  function drawUncle(c, opts) {
    const {
      x, y, expr = 'happy', lean = 5, hasKulhad = false, kulhadSlosh = 0,
      noteWave = 0, railWorldX = 984, railWorldY = 308, t = 0,
      sweaterHex = '#059669', pantsHex = '#d6c7a9', skinHex = '#df8d50',
      hasStick = false, hasGlasses = true, hasMoustache = true, isSpeaking = false
    } = opts;
    const sw = make4StopPalette(sweaterHex, DEFAULT_SWEATER_PAL);
    const skinHi = shadeHex(skinHex, 1.15, 25);
    const skinDark = shadeHex(skinHex, 0.65, 0);
    const pMid = pantsHex || '#dfd0b5';
    const pDark = shadeHex(pMid, 0.80, 0);

    c.save();
    c.translate(x, y);

    c.save(); c.translate(26, -11); drawLeatherShoeLeft(c, true); c.restore();
    const kGrad = c.createLinearGradient(-16, -90, 48, -90);
    kGrad.addColorStop(0, pDark); kGrad.addColorStop(0.5, pMid); kGrad.addColorStop(1, shadeHex(pDark, 0.82, 0));
    c.fillStyle = kGrad;
    c.beginPath(); c.moveTo(2, -98); c.lineTo(44, -98); c.lineTo(47, -14); c.lineTo(8, -14); c.closePath(); c.fill();
    c.fillStyle = 'rgba(76, 58, 37, 0.55)';
    c.fillRect(1, -86, 6, 72);

    c.save(); c.translate(-22, -11); drawLeatherShoeLeft(c, false); c.restore();
    c.fillStyle = kGrad;
    c.beginPath(); c.moveTo(-42, -98); c.lineTo(2, -98); c.lineTo(0, -14); c.lineTo(-42, -14); c.closePath(); c.fill();
    c.strokeStyle = 'rgba(130, 102, 70, 0.55)'; c.lineWidth = 2;
    c.beginPath(); c.moveTo(-41, -18); c.lineTo(-1, -18); c.stroke();

    const waistWorldX = x;
    const waistWorldY = y - 96;
    const lr = -lean * Math.PI / 180;
    const dxR = railWorldX - waistWorldX;
    const dyR = railWorldY - waistWorldY;
    const targetRailLocalX = dxR * Math.cos(-lr) - dyR * Math.sin(-lr);
    const targetRailLocalY = dxR * Math.sin(-lr) + dyR * Math.cos(-lr);

    c.save();
    c.translate(0, -96);
    c.rotate(lr);

    // Far/Right arm
    c.strokeStyle = sw[1]; c.lineWidth = 28; c.lineCap = 'round';
    c.beginPath();
    c.moveTo(32, -52);
    c.quadraticCurveTo(targetRailLocalX - 24, (targetRailLocalY - 38) * 0.55, targetRailLocalX - 4, targetRailLocalY + 2);
    c.stroke();
    c.fillStyle = sw[3];
    c.beginPath(); c.ellipse(targetRailLocalX - 6, targetRailLocalY + 4, 13, 8, -0.5, 0, Math.PI * 2); c.fill();

    // Sweater torso
    const swGrad = c.createRadialGradient(-8, -45, 8, 2, -32, 75);
    swGrad.addColorStop(0, sw[0]); swGrad.addColorStop(0.55, sw[1]); swGrad.addColorStop(1, sw[2]);
    c.fillStyle = swGrad;
    c.beginPath();
    c.moveTo(-46, -54);
    c.bezierCurveTo(-40, -78, -12, -84, 24, -78);
    c.bezierCurveTo(46, -72, 52, -48, 48, -10);
    c.quadraticCurveTo(2, 6, -42, -8);
    c.closePath(); c.fill();

    c.fillStyle = sw[3];
    c.beginPath();
    c.moveTo(-43, -15); c.quadraticCurveTo(4, -2, 48, -15);
    c.lineTo(46, 0); c.quadraticCurveTo(4, 13, -41, -1);
    c.closePath(); c.fill();

    // Near/Left reaching arm
    c.save();
    c.translate(-38, -56);
    const armAngle = hasStick ? -1.05 : (hasKulhad ? (expr === 'panic' ? -0.34 : -0.44) : -0.40);
    c.rotate(armAngle);
    const sleeveGrad = c.createLinearGradient(0, -14, 0, 16);
    sleeveGrad.addColorStop(0, sw[0]); sleeveGrad.addColorStop(0.6, sw[1]); sleeveGrad.addColorStop(1, sw[3]);
    c.fillStyle = sleeveGrad;
    c.beginPath();
    c.moveTo(6, -16);
    c.bezierCurveTo(-24, -18, -54, -10, -88, -10);
    c.lineTo(-90, 18);
    c.bezierCurveTo(-56, 22, -24, 22, 6, 16);
    c.closePath(); c.fill();
    c.fillStyle = sw[3];
    roundRect(c, -96, -13, 14, 34, 6); c.fill();

    const skinHand = c.createRadialGradient(-108, -2, 3, -108, 4, 26);
    skinHand.addColorStop(0, skinHi); skinHand.addColorStop(1, skinDark);
    c.fillStyle = skinHand;
    c.beginPath();
    c.moveTo(-94, -8);
    c.bezierCurveTo(-102, -12, -108, -22, -116, -24);
    c.bezierCurveTo(-122, -24, -122, -16, -116, -10);
    c.bezierCurveTo(-128, -14, -138, -14, -141, -7);
    c.bezierCurveTo(-142, -1, -132, 2, -118, 2);
    c.bezierCurveTo(-132, 5, -139, 11, -136, 16);
    c.bezierCurveTo(-133, 21, -121, 17, -110, 11);
    c.bezierCurveTo(-116, 18, -118, 26, -112, 28);
    c.bezierCurveTo(-106, 29, -98, 18, -94, 10);
    c.closePath(); c.fill();

    if (hasStick) {
      c.save();
      c.translate(-112, 0);
      c.rotate(0.45);
      c.fillStyle = '#78350f';
      roundRect(c, -6, -88, 12, 105, 5); c.fill();
      c.fillStyle = '#b45309';
      c.fillRect(-3, -84, 4, 96);
      c.restore();
    }

    if (hasKulhad) {
      c.save();
      c.translate(-116, -20);
      c.rotate(-armAngle - lr);
      drawKulhad(c, 0, 0, 0.88, kulhadSlosh * 0.14, false, kulhadSlosh * 3.5);
      c.strokeStyle = 'rgba(255,255,255,0.55)'; c.lineWidth = 2.2; c.lineCap = 'round';
      const stOff = (t * 2.2) % 1;
      c.globalAlpha = Math.sin(stOff * Math.PI) * 0.65;
      c.beginPath();
      c.moveTo(0, -22 - stOff * 12);
      c.quadraticCurveTo(-8 - stOff * 10, -34 - stOff * 12, -4 - stOff * 18, -46 - stOff * 10);
      c.stroke();
      c.globalAlpha = 1;
      c.restore();
    }

    if (noteWave > 0.01) {
      c.save();
      c.translate(-128, 14);
      c.rotate(-armAngle - lr + Math.sin(t * 22) * 0.25 - 0.15);
      c.fillStyle = '#86efac';
      roundRect(c, -22, -10, 32, 16, 2); c.fill();
      c.strokeStyle = '#15803d'; c.lineWidth = 1.4; c.stroke();
      c.fillStyle = '#14532d'; c.font = '800 8px sans-serif'; c.textAlign = 'center';
      c.fillText('₹10', -6, 1);
      c.restore();
    }
    c.restore();

    // Lavender Knit Muffler
    c.save();
    c.translate(-2, -74);
    c.rotate(-0.14);
    const mGrad = c.createLinearGradient(-40, -14, 40, 14);
    mGrad.addColorStop(0, '#e9d8fd'); mGrad.addColorStop(0.5, '#b497e0'); mGrad.addColorStop(1, '#6c4ca6');
    c.fillStyle = mGrad;
    c.beginPath(); c.ellipse(0, 0, 42, 17, 0, 0, Math.PI * 2); c.fill();
    c.strokeStyle = 'rgba(237,233,254,0.6)'; c.lineWidth = 2.6;
    c.beginPath(); c.moveTo(-36, -4); c.quadraticCurveTo(0, 11, 36, -4); c.stroke();
    c.strokeStyle = 'rgba(76,29,149,0.45)'; c.lineWidth = 2;
    c.beginPath(); c.moveTo(-30, 8); c.quadraticCurveTo(0, 18, 30, 8); c.stroke();
    c.restore();

    // Head
    c.save();
    c.translate(-4, -124);
    c.rotate(-0.15);
    c.fillStyle = '#c8723c';
    c.beginPath(); c.ellipse(-47, 5, 9.5, 13.5, 0, 0, Math.PI * 2); c.fill();
    c.beginPath(); c.ellipse(47, 5, 9.5, 13.5, 0, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#182138';
    c.beginPath(); c.ellipse(-43, -4, 10, 18, -0.25, 0, Math.PI * 2); c.fill();
    c.beginPath(); c.ellipse(43, -4, 10, 18, 0.22, 0, Math.PI * 2); c.fill();

    const fGrad = c.createRadialGradient(-16, -22, 6, 0, 0, 56);
    fGrad.addColorStop(0, skinHi); fGrad.addColorStop(0.55, skinHex); fGrad.addColorStop(1, skinDark);
    c.fillStyle = fGrad;
    c.beginPath(); c.ellipse(0, 0, 45, 48, 0, 0, Math.PI * 2); c.fill();

    c.fillStyle = 'rgba(255,247,230,0.45)';
    c.beginPath(); c.ellipse(-14, -34, 12, 4.8, -0.3, 0, Math.PI * 2); c.fill();

    if (hasGlasses) {
      c.save();
      c.strokeStyle = '#1e293b'; c.lineWidth = 2.8; c.fillStyle = 'rgba(224,242,254,0.34)';
      c.beginPath(); c.ellipse(-19, -36, 13.5, 8.5, 0, 0, Math.PI * 2); c.fill(); c.stroke();
      c.beginPath(); c.ellipse(15, -36, 13.5, 8.5, 0, 0, Math.PI * 2); c.fill(); c.stroke();
      c.beginPath(); c.moveTo(-5.5, -36); c.quadraticCurveTo(-2, -41, 1.5, -36); c.stroke();
      c.strokeStyle = 'rgba(255,255,255,0.72)'; c.lineWidth = 1.8;
      c.beginPath(); c.moveTo(-25, -40); c.lineTo(-20, -32); c.moveTo(9, -40); c.lineTo(14, -32); c.stroke();
      c.restore();
    }

    const mouthTalk = isSpeaking ? Math.abs(Math.sin(t * 14)) : 0;
    if (expr === 'happy' && mouthTalk < 0.25) {
      c.strokeStyle = '#1b110c'; c.lineWidth = 4.6; c.lineCap = 'round';
      c.beginPath(); c.moveTo(-32, -18); c.quadraticCurveTo(-18, -28, -5, -19); c.stroke();
      c.beginPath(); c.moveTo(4, -20); c.quadraticCurveTo(18, -30, 31, -20); c.stroke();
      c.beginPath(); c.moveTo(-30, -2); c.quadraticCurveTo(-19, -15, -8, -3); c.stroke();
      c.beginPath(); c.moveTo(5, -4); c.quadraticCurveTo(16, -17, 27, -5); c.stroke();
      c.fillStyle = '#ea985c'; c.beginPath(); c.ellipse(-3, 5, 5.5, 6.2, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#ffffff';
      c.beginPath(); c.moveTo(-22, 24); c.quadraticCurveTo(0, 44, 22, 22); c.quadraticCurveTo(0, 30, -22, 24); c.fill();
    } else {
      c.strokeStyle = '#1b110c'; c.lineWidth = 5; c.lineCap = 'round';
      if (expr === 'angry') {
        c.beginPath(); c.moveTo(-35, -24); c.lineTo(-5, -16); c.stroke();
        c.beginPath(); c.moveTo(35, -24); c.lineTo(5, -16); c.stroke();
      } else {
        c.beginPath(); c.moveTo(-35, -18); c.quadraticCurveTo(-20, -34, -4, -22); c.stroke();
        c.beginPath(); c.moveTo(5, -24); c.quadraticCurveTo(20, -36, 35, -22); c.stroke();
      }
      c.fillStyle = '#ffffff';
      c.beginPath(); c.ellipse(-18, -4, 13, 15, 0, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.ellipse(16, -6, 14, 16, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#111827';
      c.beginPath(); c.arc(-22, -1, 5, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.arc(11, -2, 5.2, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#ffffff';
      c.beginPath(); c.arc(-24, -3, 2, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.arc(9, -4, 2.1, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#ea985c'; c.beginPath(); c.ellipse(-2, 6, 5.6, 6.5, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#3b0910';
      c.beginPath(); c.moveTo(-24, 24); c.quadraticCurveTo(0, 16, 22, 23); c.quadraticCurveTo(20, 44, -1, 45); c.quadraticCurveTo(-22, 44, -24, 24); c.fill();
      c.fillStyle = '#ffffff';
      c.beginPath(); c.moveTo(-20, 24); c.quadraticCurveTo(0, 20, 18, 24); c.lineTo(16, 29); c.quadraticCurveTo(0, 26, -18, 29); c.closePath(); c.fill();
      c.fillStyle = '#fb7185';
      c.beginPath(); c.ellipse(-1, 40, 12, 6, 0, 0, Math.PI * 2); c.fill();
      if (expr === 'panic' || expr === 'scared') {
        const swY = ((t * 1.8) % 1) * 7;
        c.fillStyle = '#bae6fd';
        c.beginPath(); c.ellipse(36, -12 + swY, 3.8, 6.2, 0.2, 0, Math.PI * 2); c.fill();
        c.beginPath(); c.ellipse(-38, -22 + swY, 3.2, 5.2, -0.2, 0, Math.PI * 2); c.fill();
      }
    }

    if (hasMoustache) {
      c.fillStyle = '#171110';
      c.beginPath();
      c.moveTo(-34, 23);
      c.bezierCurveTo(-27, 9, -12, 6, -1, 12);
      c.bezierCurveTo(10, 5, 25, 8, 34, 20);
      c.bezierCurveTo(31, 27, 21, 25, 12, 20);
      c.bezierCurveTo(5, 17, 1, 19, -2, 19);
      c.bezierCurveTo(-9, 18, -17, 22, -26, 27);
      c.bezierCurveTo(-32, 30, -36, 27, -34, 23);
      c.closePath(); c.fill();
    }

    c.restore();
    c.restore();
    c.restore();
  }

  function drawChaiBoy(c, opts) {
    const {
      x = 600, groundY = 646, gaitMode = 'walk', phase01 = 0, expr = 'happy',
      reachAmt = 0.05, trayCount = 4, trayRaise = 0, sloshStrength = 0.14,
      dustActive = false, t = 0,
      hoodieHex = '#1d4ed8', pantsHex = '#334155', skinHex = '#e99e63',
      shoeHex = '#dc2626', hairHex = '#182138', showShadows = true,
      facing = 1, scale = 1.0, isSpeaking = false, hasGlasses = false, isGirl = false
    } = opts;

    const hd = make4StopPalette(hoodieHex, DEFAULT_HOODIE_PAL);
    const jMid = pantsHex || '#64748b';
    const jDark = shadeHex(jMid, 0.72, 0);
    const jLight = shadeHex(jMid, 1.25, 20);
    const skinHi = shadeHex(skinHex, 1.15, 24);
    const skinDark = shadeHex(skinHex, 0.65, 0);

    const L1 = 52;
    const L2 = 48;
    const HIP_Y_LOCAL = -114;

    let fGait, bGait;
    if (gaitMode === 'still' || gaitMode === 'idle' || gaitMode === 'talk') {
      fGait = { thigh: 10, knee: 6, footC: 0 };
      bGait = { thigh: -10, knee: 8, footC: 0 };
    } else if (gaitMode === 'jump') {
      const air = Math.abs(Math.sin(t * 4.5));
      fGait = { thigh: 32 * air, knee: 45 * air, footC: 12 };
      bGait = { thigh: -22 * air, knee: 50 * air, footC: 16 };
    } else {
      const table = gaitMode === 'run' ? RUN_RIGHT_POSES : WALK_RIGHT_POSES;
      fGait = sampleGait(table, phase01);
      bGait = sampleGait(table, phase01 + 0.5);
    }

    const fFK = solveLegRightFK(L1, L2, fGait.thigh, fGait.knee, fGait.footC, 1.0);
    const bFK = solveLegRightFK(L1, L2, bGait.thigh, bGait.knee, bGait.footC, 0.93);

    const fBaseY = groundY;
    const bBaseY = groundY - 7;
    const fGap = fBaseY - (groundY + HIP_Y_LOCAL + fFK.soleBottomY);
    const bGap = bBaseY - (groundY + HIP_Y_LOCAL - 2 + bFK.soleBottomY);
    const flightLift = (gaitMode === 'run') ? Math.max(0, Math.sin(phase01 * Math.PI * 4 - 0.85)) * 8.5 : (gaitMode === 'jump' ? Math.abs(Math.sin(t * 4.5)) * 55 : 0);
    const dy = Math.min(fGap, bGap) - flightLift;

    const hipWorldY = groundY + HIP_Y_LOCAL + dy;
    const fOffFloor = Math.max(0, fBaseY - (hipWorldY + fFK.soleBottomY));
    const bOffFloor = Math.max(0, bBaseY - (hipWorldY - 2 + bFK.soleBottomY));

    c.save();
    c.translate(x, groundY);
    c.scale(facing * scale, scale);
    c.translate(-x, -groundY);

    if (showShadows) {
      c.save();
      c.fillStyle = 'rgba(7, 16, 38, 0.34)';
      c.beginPath(); c.ellipse(x - 24, groundY + 4, 88, 16, -0.05, 0, Math.PI * 2); c.fill();
      c.fillStyle = `rgba(5, 11, 28, ${clamp(0.46 - bOffFloor * 0.015, 0.14, 0.48).toFixed(2)})`;
      c.beginPath(); c.ellipse(x - 10 + bFK.footMidX, bBaseY + 1, 30 + Math.min(18, bOffFloor) * 0.5, 6.2, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = `rgba(5, 11, 28, ${clamp(0.56 - fOffFloor * 0.016, 0.16, 0.56).toFixed(2)})`;
      c.beginPath(); c.ellipse(x + 8 + fFK.footMidX, fBaseY + 1, 33 + Math.min(18, fOffFloor) * 0.5, 6.8, 0, 0, Math.PI * 2); c.fill();
      c.restore();
    }

    if (dustActive) {
      for (let d = 0; d < 2; d++) {
        const dp = (phase01 * 2 + d * 0.5) % 1;
        const dx = x - 34 - dp * 78;
        const dyD = groundY - 4 - dp * 14;
        const scD = 0.65 + dp * 0.55;
        c.save();
        c.translate(dx, dyD);
        c.scale(scD, scD * 0.72);
        c.globalAlpha = Math.sin(dp * Math.PI) * 0.5;
        c.fillStyle = d === 0 ? '#e2e8f0' : '#f8fafc';
        c.beginPath();
        c.moveTo(-36, 4); c.bezierCurveTo(-34, -8, -18, -14, -8, -6);
        c.bezierCurveTo(2, -20, 20, -20, 28, -8);
        c.bezierCurveTo(40, -10, 46, 0, 42, 8);
        c.bezierCurveTo(24, 13, -22, 13, -36, 4);
        c.closePath(); c.fill();
        c.restore();
      }
    }

    c.save();
    c.translate(x, hipWorldY);

    // Back leg
    c.save();
    c.translate(-10, -2);
    c.rotate(bFK.cThigh);
    const jbGrad = c.createLinearGradient(-14, 0, 14, 0);
    jbGrad.addColorStop(0, jDark); jbGrad.addColorStop(0.6, jMid); jbGrad.addColorStop(1, '#0f172a');
    c.fillStyle = jbGrad;
    roundRect(c, -15, -10, 30, L1 + 10, 14); c.fill();
    c.translate(0, L1);
    c.rotate(bFK.cShin);
    c.fillStyle = jbGrad;
    c.beginPath(); c.arc(0, 0, 12.5, 0, Math.PI * 2); c.fill();
    roundRect(c, -12, 0, 24, L2 + 2, 10); c.fill();
    c.fillStyle = '#0f172a';
    c.beginPath(); c.ellipse(0, L2 - 2, 11.5, 4.5, 0, 0, Math.PI * 2); c.fill();
    c.translate(0, L2);
    c.rotate(bFK.cAnkle);
    drawHumanSneakerRight(c, true, shoeHex);
    c.restore();

    // Front leg
    c.save();
    c.translate(8, 0);
    c.rotate(fFK.cThigh);
    const jfGrad = c.createLinearGradient(-15, 0, 15, 0);
    jfGrad.addColorStop(0, jLight); jfGrad.addColorStop(0.55, jMid); jfGrad.addColorStop(1, jDark);
    c.fillStyle = jfGrad;
    roundRect(c, -16, -10, 32, L1 + 10, 15); c.fill();
    c.translate(0, L1);
    c.rotate(fFK.cShin);
    c.fillStyle = jfGrad;
    c.beginPath(); c.arc(0, 0, 13.5, 0, Math.PI * 2); c.fill();
    roundRect(c, -13, 0, 26, L2 + 2, 11); c.fill();
    c.fillStyle = '#182030';
    c.beginPath(); c.ellipse(0, L2 - 2, 12.5, 4.8, 0, 0, Math.PI * 2); c.fill();
    c.translate(0, L2);
    c.rotate(fFK.cAnkle);
    drawHumanSneakerRight(c, false, shoeHex);
    c.restore();

    // Leaning upper body
    const w2 = phase01 * Math.PI * 2;
    const torsoLeanDeg = gaitMode === 'run'
      ? 11 + Math.sin(w2 * 2) * 1.6
      : (gaitMode === 'walk' ? 4 + Math.sin(w2 * 2) * 1.0 : 2);

    c.save();
    c.rotate(torsoLeanDeg * Math.PI / 180);

    const trayX = lerp(-62, 58, trayRaise);
    const trayY = lerp(-42, -78, trayRaise) + Math.sin(w2 * 2 - 0.6) * (gaitMode === 'run' ? 4.5 : 1.5);
    const trayTilt = sloshStrength * Math.cos(w2) * 0.06 - (gaitMode === 'run' ? 0.06 : 0.0);

    if (trayCount > 0) {
      c.strokeStyle = hd[2]; c.lineWidth = 28; c.lineCap = 'round';
      c.beginPath();
      c.moveTo(-24, -68);
      c.quadraticCurveTo(trayX * 0.55 - 16, trayY + 28, trayX, trayY + 14);
      c.stroke();
      c.strokeStyle = hd[3]; c.lineWidth = 2;
      c.beginPath(); c.arc(trayX, trayY + 12, 12, 0, Math.PI * 2); c.stroke();
    } else {
      c.save();
      c.translate(-22, -72);
      c.rotate((gaitMode === 'run' ? -0.55 : -0.25) - Math.sin(w2) * 0.35);
      c.strokeStyle = hd[2]; c.lineWidth = 26; c.lineCap = 'round';
      c.beginPath(); c.moveTo(0, 0); c.lineTo(-10, 56); c.stroke();
      c.fillStyle = skinHex; c.beginPath(); c.arc(-10, 62, 11, 0, Math.PI * 2); c.fill();
      c.restore();
    }

    // Hoodie torso
    c.fillStyle = '#1e293b';
    roundRect(c, -36, -16, 72, 26, 12); c.fill();

    const bodyGrad = c.createRadialGradient(-8, -74, 8, 2, -48, 86);
    bodyGrad.addColorStop(0, hd[0]); bodyGrad.addColorStop(0.55, hd[1]); bodyGrad.addColorStop(1, hd[2]);
    c.fillStyle = bodyGrad;
    c.beginPath();
    c.moveTo(-42, -74);
    c.bezierCurveTo(-36, -100, -10, -106, 28, -96);
    c.bezierCurveTo(46, -90, 50, -64, 42, -16);
    c.quadraticCurveTo(0, 0, -40, -14);
    c.closePath(); c.fill();

    c.fillStyle = hd[2]; c.globalAlpha = 0.35;
    roundRect(c, -22, -48, 52, 28, 10); c.fill();
    c.globalAlpha = 1;
    c.fillStyle = hd[3];
    c.beginPath();
    c.moveTo(-41, -18); c.quadraticCurveTo(0, -4, 43, -19);
    c.lineTo(40, -5); c.quadraticCurveTo(0, 9, -39, -6);
    c.closePath(); c.fill();

    c.fillStyle = hd[2];
    c.beginPath(); c.ellipse(0, -90, 40, 17, -0.06, 0, Math.PI * 2); c.fill();
    const stringLag = (gaitMode === 'run' ? -18 : (gaitMode === 'walk' ? -6 : 0)) + Math.sin(w2 * 2) * 4;
    c.strokeStyle = '#f8fafc'; c.lineWidth = 3.2; c.lineCap = 'round';
    c.beginPath();
    c.moveTo(8, -80); c.quadraticCurveTo(6 + stringLag * 0.5, -52, 2 + stringLag, -26);
    c.moveTo(22, -79); c.quadraticCurveTo(20 + stringLag * 0.5, -50, 16 + stringLag, -24);
    c.stroke();
    c.fillStyle = '#cbd5e1';
    c.beginPath(); c.arc(2 + stringLag, -26, 2.8, 0, Math.PI * 2); c.arc(16 + stringLag, -24, 2.8, 0, Math.PI * 2); c.fill();

    // Silver tray + kulhads + splashes
    if (trayCount > 0) {
      c.save();
      c.translate(trayX, trayY);
      c.rotate(trayTilt);
      c.fillStyle = '#1e293b';
      c.beginPath(); c.ellipse(0, 7, 74, 21, 0, 0, Math.PI * 2); c.fill();
      const trRim = c.createLinearGradient(-74, 0, 74, 0);
      trRim.addColorStop(0, '#f8fafc'); trRim.addColorStop(0.4, '#94a3b8'); trRim.addColorStop(0.75, '#e2e8f0'); trRim.addColorStop(1, '#475569');
      c.fillStyle = trRim;
      c.beginPath(); c.ellipse(0, 0, 74, 20.5, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#475569';
      c.beginPath(); c.ellipse(0, -1, 64, 14.5, 0, 0, Math.PI * 2); c.fill();

      const cupSlots = [[-32, -24, 0.90], [28, -21, 0.88], [-4, -12, 0.94], [46, -10, 0.90]];
      for (let i = 0; i < Math.min(trayCount, cupSlots.length); i++) {
        const [cx, cy, cs] = cupSlots[i];
        drawKulhad(c, cx, cy, cs, -sloshStrength * 0.09, true, -sloshStrength * 2.5);
      }

      if (sloshStrength > 0.15) {
        c.save();
        const spWave = Math.sin(w2 * 2 + 0.6) * 5;
        c.fillStyle = '#f3cb88';
        for (let i = 0; i < Math.min(trayCount, 3); i++) {
          const [cx, cy] = cupSlots[i];
          c.beginPath();
          c.moveTo(cx - 4, cy - 18);
          c.quadraticCurveTo(cx - 24 * sloshStrength, cy - 36 - spWave, cx - 34 * sloshStrength, cy - 22 - spWave);
          c.quadraticCurveTo(cx - 18 * sloshStrength, cy - 24, cx - 4, cy - 12);
          c.closePath(); c.fill();
          c.beginPath();
          c.arc(cx - 38 * sloshStrength, cy - 30 - spWave, 3.8 * sloshStrength, 0, Math.PI * 2);
          c.arc(cx - 22 * sloshStrength, cy - 42 + spWave * 0.6, 3.0 * sloshStrength, 0, Math.PI * 2);
          c.fill();
        }
        c.restore();
      }

      c.strokeStyle = 'rgba(255,255,255,0.48)'; c.lineWidth = 2.2; c.lineCap = 'round';
      const stP = (t * 1.9) % 1;
      c.globalAlpha = Math.sin(stP * Math.PI) * 0.55;
      for (let i = 0; i < Math.min(trayCount, 2); i++) {
        const sx = cupSlots[i][0];
        const sy = cupSlots[i][1] - 24;
        c.beginPath();
        c.moveTo(sx, sy);
        c.quadraticCurveTo(sx - 10 - sloshStrength * 18, sy - 14 - stP * 10, sx - 6 - sloshStrength * 34, sy - 28 - stP * 12);
        c.stroke();
      }
      c.globalAlpha = 1;
      c.fillStyle = skinHex;
      [-14, -4, 6, 16].forEach((fx) => { roundRect(c, fx - 4.5, 13, 9, 13, 4.5); c.fill(); });
      c.restore();
    }

    // Front reaching/gesturing arm
    c.save();
    c.translate(22, -74);
    const speakWave = isSpeaking ? Math.sin(t * 7) * 8 : 0;
    const armDeg = lerp(18, -34, reachAmt) + (gaitMode === 'run' ? Math.sin(w2) * 3.5 : speakWave);
    c.rotate(armDeg * Math.PI / 180);
    const slGrad = c.createLinearGradient(0, -14, 0, 16);
    slGrad.addColorStop(0, hd[0]); slGrad.addColorStop(0.55, hd[1]); slGrad.addColorStop(1, hd[3]);
    c.fillStyle = slGrad;
    c.beginPath();
    c.moveTo(-6, -15);
    c.bezierCurveTo(28, -16, 62, -10, 92, -8);
    c.lineTo(92, 16);
    c.bezierCurveTo(60, 20, 28, 22, -6, 17);
    c.closePath(); c.fill();
    c.fillStyle = hd[3];
    roundRect(c, 84, -12, 14, 32, 6); c.fill();
    const hGrad = c.createRadialGradient(112, -2, 3, 114, 4, 28);
    hGrad.addColorStop(0, skinHi); hGrad.addColorStop(1, skinDark);
    c.fillStyle = hGrad;
    c.beginPath();
    c.moveTo(96, -8);
    c.bezierCurveTo(102, -12, 108, -22, 114, -25);
    c.bezierCurveTo(120, -26, 121, -17, 116, -11);
    c.bezierCurveTo(127, -16, 138, -17, 142, -10);
    c.bezierCurveTo(144, -4, 133, 0, 118, 0);
    c.bezierCurveTo(132, 3, 141, 8, 138, 14);
    c.bezierCurveTo(136, 20, 124, 16, 113, 10);
    c.bezierCurveTo(120, 17, 123, 25, 117, 28);
    c.bezierCurveTo(111, 30, 103, 19, 96, 11);
    c.closePath(); c.fill();
    c.restore();

    // Head
    c.save();
    c.translate(4, -144);
    c.rotate(-torsoLeanDeg * 0.42 * Math.PI / 180);

    c.fillStyle = shadeHex(skinHex, 0.92, 0);
    c.beginPath(); c.ellipse(-52, 10, 11, 16, -0.2, 0, Math.PI * 2); c.fill();
    c.strokeStyle = 'rgba(156,78,36,0.5)'; c.lineWidth = 2.2;
    c.beginPath(); c.arc(-51, 11, 6, 1.2, 4.4); c.stroke();

    const bfGrad = c.createRadialGradient(-16, -20, 8, 0, 0, 62);
    bfGrad.addColorStop(0, skinHi); bfGrad.addColorStop(0.55, skinHex); bfGrad.addColorStop(1, skinDark);
    c.fillStyle = bfGrad;
    c.beginPath(); c.ellipse(0, 0, 56, 56, -0.05, 0, Math.PI * 2); c.fill();

    const hrHi = shadeHex(hairHex, 1.6, 30);
    const hrGrad = c.createRadialGradient(-16, -36, 6, 0, -18, 64);
    hrGrad.addColorStop(0, hrHi); hrGrad.addColorStop(0.45, hairHex); hrGrad.addColorStop(1, '#090c17');
    c.fillStyle = hrGrad;
    if (isGirl) {
      c.beginPath(); c.ellipse(-44, 18, 22, 48, 0.15, 0, Math.PI * 2); c.fill();
    }
    c.beginPath();
    c.moveTo(-53, 8);
    c.bezierCurveTo(-58, -42, -10, -64, 34, -52);
    c.bezierCurveTo(50, -48, 56, -30, 55, -12);
    c.bezierCurveTo(48, -30, 32, -39, 14, -40);
    c.bezierCurveTo(-6, -40, -24, -34, -38, -22);
    c.bezierCurveTo(-46, -12, -50, 0, -53, 8);
    c.closePath(); c.fill();
    c.strokeStyle = 'rgba(96, 165, 250, 0.5)'; c.lineWidth = 3.2; c.lineCap = 'round';
    c.beginPath(); c.moveTo(-42, -26); c.quadraticCurveTo(-22, -56, 16, -52); c.stroke();

    const talkOpen = isSpeaking ? Math.abs(Math.sin(t * 14)) : 0;
    if (expr === 'happy' || expr === 'neutral') {
      c.strokeStyle = '#151214'; c.lineWidth = 5; c.lineCap = 'round';
      c.beginPath(); c.moveTo(-24, -30); c.quadraticCurveTo(-6, -42, 10, -30); c.stroke();
      c.beginPath(); c.moveTo(22, -30); c.quadraticCurveTo(36, -40, 48, -28); c.stroke();
      c.fillStyle = '#ffffff';
      c.beginPath(); c.ellipse(-4, -6, 15, 19, 0, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.ellipse(34, -6, 15, 19, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#111827';
      c.beginPath(); c.arc(2, -5, 6.2, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.arc(39, -5, 6.2, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#ffffff';
      c.beginPath(); c.arc(0, -9, 2.5, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.arc(37, -9, 2.5, 0, Math.PI * 2); c.fill();
      c.fillStyle = 'rgba(251,113,133,0.42)';
      c.beginPath(); c.ellipse(-20, 12, 8, 4.5, 0, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.ellipse(46, 11, 7, 4.5, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = shadeHex(skinHex, 0.96, 0); c.beginPath(); c.ellipse(18, 9, 4.8, 4, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#ffffff';
      const smileDrop = 22 + talkOpen * 12;
      c.beginPath(); c.moveTo(-10, 22); c.quadraticCurveTo(18, 44 + talkOpen * 8, 40, 20); c.quadraticCurveTo(16, smileDrop, -10, 22); c.fill();
      c.fillStyle = '#fb7185';
      c.beginPath(); c.ellipse(15, 32, 10, 5.5 + talkOpen * 4, 0, 0, Math.PI * 2); c.fill();
    } else {
      c.strokeStyle = '#151214'; c.lineWidth = 5.4; c.lineCap = 'round';
      c.beginPath(); c.moveTo(-26, -28); c.quadraticCurveTo(-8, -42, 8, -32); c.stroke();
      c.beginPath(); c.moveTo(22, -32); c.quadraticCurveTo(36, -42, 50, -28); c.stroke();
      c.fillStyle = '#ffffff';
      c.beginPath(); c.ellipse(-4, -6, 17, 22, -0.05, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.ellipse(34, -7, 17, 22, 0.05, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#0f172a';
      c.beginPath(); c.arc(3, -10, 6.2, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.arc(40, -10, 6.2, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#ffffff';
      c.beginPath(); c.arc(0.5, -13, 2.5, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.arc(37.5, -13, 2.5, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#7dd3fc';
      c.beginPath(); c.ellipse(-14, 18, 5, 11, 0.45, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#fff';
      c.beginPath(); c.ellipse(-16, 15, 1.8, 3.8, 0.45, 0, Math.PI * 2); c.fill();
      c.fillStyle = shadeHex(skinHex, 0.96, 0); c.beginPath(); c.ellipse(18, 10, 4.8, 3.8, 0, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#3d0814';
      c.beginPath(); c.moveTo(-14, 24); c.quadraticCurveTo(18, 13, 44, 24); c.quadraticCurveTo(40, 49, 14, 50); c.quadraticCurveTo(-14, 48, -14, 24); c.fill();
      c.fillStyle = '#f8fafc';
      c.beginPath(); c.moveTo(-10, 24); c.quadraticCurveTo(18, 18, 40, 24); c.lineTo(38, 30); c.quadraticCurveTo(16, 25, -8, 30); c.closePath(); c.fill();
      c.fillStyle = '#fb7185';
      c.beginPath(); c.ellipse(15, 43, 18, 9, 0, 0, Math.PI * 2); c.fill();
      const swB = ((t * 2.1) % 1) * 9;
      c.fillStyle = '#bae6fd';
      c.beginPath(); c.ellipse(-34 - swB * 0.4, -14 + swB, 4, 7, 0.3, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.ellipse(-42 - swB * 0.6, 8 + swB * 0.7, 3.2, 5.5, 0.4, 0, Math.PI * 2); c.fill();
    }

    if (hasGlasses) {
      c.strokeStyle = '#1e293b'; c.lineWidth = 2.8;
      c.beginPath(); c.arc(-4, -6, 17, 0, Math.PI * 2); c.stroke();
      c.beginPath(); c.arc(34, -6, 17, 0, Math.PI * 2); c.stroke();
      c.beginPath(); c.moveTo(13, -6); c.lineTo(17, -6); c.stroke();
    }

    c.restore();
    c.restore();
    c.restore();
  }

  function drawMetroCoach(c, opts) {
    const {
      worldX = 0, speedNorm = 0, doorOpen = 1.0, doorWarnBlink = false,
      uncleX = 874, uncleY = 477, uncleExpr = 'happy', uncleLean = 5,
      uncleHasKulhad = false, uncleKulhadSlosh = 0, uncleNoteWave = 0,
      t = 0, showShadows = true, stationName = 'NEW DELHI',
      uncleOpts = null
    } = opts;

    const coachTop = 148;
    const coachBot = 486;
    const vibeY = speedNorm > 0.05 ? Math.sin(t * 42) * 1.4 * speedNorm : 0;

    c.save();
    c.translate(0, vibeY);
    c.fillStyle = '#040914';
    c.fillRect(0, coachBot - 4, W, 28);

    const wheelStep = 440;
    const wOff = -((worldX * 0.4) % wheelStep + wheelStep) % wheelStep;
    for (let wx = wOff; wx < W + wheelStep; wx += wheelStep) {
      c.fillStyle = '#1e293b';
      c.beginPath(); c.ellipse(wx + 90, coachBot + 6, 28, 10, 0, 0, Math.PI * 2); c.fill();
    }

    const bodyGrad = c.createLinearGradient(0, coachTop, 0, coachBot);
    bodyGrad.addColorStop(0, '#eef2f7');
    bodyGrad.addColorStop(0.12, '#cbd5e1');
    bodyGrad.addColorStop(0.55, '#e2e8f0');
    bodyGrad.addColorStop(0.88, '#94a3b8');
    bodyGrad.addColorStop(1, '#64748b');
    c.fillStyle = bodyGrad;
    c.fillRect(0, coachTop, W, coachBot - coachTop);

    c.fillStyle = '#334155'; c.fillRect(0, coachTop, W, 16);
    c.fillStyle = '#60a5fa'; c.fillRect(0, coachTop + 16, W, 6);

    c.strokeStyle = 'rgba(71, 85, 105, 0.28)'; c.lineWidth = 2;
    [340, 725, 1030].forEach((sx) => { c.beginPath(); c.moveTo(sx, coachTop + 22); c.lineTo(sx, coachBot); c.stroke(); });

    c.fillStyle = '#1d4ed8'; c.fillRect(0, 366, W, 42);
    c.fillStyle = '#dc2626'; c.fillRect(0, 408, W, 9);
    c.fillStyle = '#facc15'; c.fillRect(0, 474, W, 6);

    [{ x: 35, w: 235 }, { x: 400, w: 280 }, { x: 1068, w: 195 }].forEach((ws) => {
      c.fillStyle = '#0f172a';
      roundRect(c, ws.x, 212, ws.w, 134, 16); c.fill();
      c.save();
      roundRect(c, ws.x + 6, 218, ws.w - 12, 122, 12); c.clip();
      const wGrad = c.createLinearGradient(ws.x, 214, ws.x, 344);
      wGrad.addColorStop(0, '#fef3c7'); wGrad.addColorStop(0.55, '#fbbf24'); wGrad.addColorStop(1, '#78350f');
      c.globalAlpha = 0.28; c.fillStyle = wGrad; c.fillRect(ws.x + 6, 218, ws.w - 12, 122);
      c.globalAlpha = 0.55; c.fillStyle = '#0b1120';
      for (let k = ws.x + 50; k < ws.x + ws.w - 30; k += 82) {
        c.beginPath(); c.arc(k, 272, 18, 0, Math.PI * 2); c.fill();
        roundRect(c, k - 24, 290, 48, 56, 14); c.fill();
      }
      c.strokeStyle = 'rgba(255,255,255,0.4)'; c.lineWidth = 2;
      for (let k = ws.x + 36; k < ws.x + ws.w - 20; k += 54) {
        c.beginPath(); c.arc(k, 240, 6, 0, Math.PI * 2); c.stroke();
      }
      c.fillStyle = 'rgba(224,242,254,0.16)';
      c.beginPath();
      c.moveTo(ws.x + 28, 218); c.lineTo(ws.x + 76, 218); c.lineTo(ws.x + 32, 342); c.lineTo(ws.x - 16, 342);
      c.closePath(); c.fill();
      c.restore();
    });

    c.fillStyle = '#090f1d';
    roundRect(c, 456, 174, 178, 28, 5); c.fill();
    c.fillStyle = '#fbbf24'; c.font = '700 13px monospace'; c.textAlign = 'center';
    c.fillText(String(stationName || 'NEW DELHI').slice(0, 14).toUpperCase() + ' →', 545, 193);

    const dLeft = 758, dRight = 994, dW = dRight - dLeft, dTop = 186, dBot = 482;
    c.fillStyle = '#1e293b';
    roundRect(c, dLeft - 10, dTop - 8, dW + 20, dBot - dTop + 8, 12); c.fill();
    c.save();
    roundRect(c, dLeft, dTop, dW, dBot - dTop, 8); c.clip();

    const intGrad = c.createLinearGradient(dLeft, dTop, dLeft, dBot);
    intGrad.addColorStop(0, '#443322'); intGrad.addColorStop(0.5, '#2b2016'); intGrad.addColorStop(1, '#120d09');
    c.fillStyle = intGrad;
    c.fillRect(dLeft, dTop, dW, dBot - dTop);

    const bulb = c.createRadialGradient(876, 196, 10, 876, 236, 195);
    bulb.addColorStop(0, 'rgba(255, 244, 196, 0.55)');
    bulb.addColorStop(1, 'rgba(251, 191, 36, 0)');
    c.fillStyle = bulb; c.fillRect(dLeft, dTop, dW, dBot - dTop);

    c.fillStyle = '#334155'; c.fillRect(dLeft, dBot - 22, dW, 22);
    c.fillStyle = '#facc15'; c.fillRect(dLeft, dBot - 5, dW, 5);
    c.fillStyle = '#64748b'; c.fillRect(880, dTop, 8, dBot - dTop - 22);

    if (showShadows) {
      c.fillStyle = 'rgba(0, 0, 0, 0.36)';
      c.beginPath(); c.ellipse(uncleX + 46, uncleY - 125, 40, 88, 0.12, 0, Math.PI * 2); c.fill();
      c.fillStyle = 'rgba(0, 0, 0, 0.65)';
      c.beginPath(); c.ellipse(uncleX - 24, dBot - 4, 28, 5.5, 0, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.ellipse(uncleX + 26, dBot - 4, 28, 5.5, 0, 0, Math.PI * 2); c.fill();
    }

    const closedFrac = clamp(1 - doorOpen, 0, 0.42);
    if (closedFrac > 0.01) {
      const panelW = (dW * 0.5) * closedFrac;
      c.fillStyle = 'rgba(203, 213, 225, 0.85)';
      c.fillRect(dLeft, dTop, panelW, dBot - dTop);
      c.fillStyle = 'rgba(15, 23, 42, 0.45)';
      c.fillRect(dLeft + 8, dTop + 26, Math.max(0, panelW - 18), 140);
      c.fillStyle = '#0f172a'; c.fillRect(dLeft + panelW - 6, dTop, 6, dBot - dTop);
      c.fillStyle = 'rgba(203, 213, 225, 0.82)';
      c.fillRect(dRight - panelW, dTop, panelW, dBot - dTop);
      c.fillStyle = '#0f172a'; c.fillRect(dRight - panelW, dTop, 6, dBot - dTop);
    }
    c.restore();

    const blinkColor = doorWarnBlink ? (Math.sin(t * 18) > 0 ? '#ef4444' : '#f59e0b') : '#22c55e';
    c.fillStyle = '#0f172a'; roundRect(c, 858, 160, 36, 14, 7); c.fill();
    c.fillStyle = blinkColor; c.beginPath(); c.arc(876, 167, 5, 0, Math.PI * 2); c.fill();

    c.fillStyle = '#334155';
    c.fillRect(dLeft - 2, dTop + 18, 12, 10); c.fillRect(dLeft - 2, dBot - 30, 12, 10);
    const rGrad = c.createLinearGradient(dLeft + 4, 0, dLeft + 15, 0);
    rGrad.addColorStop(0, '#a16207'); rGrad.addColorStop(0.4, '#fef08a'); rGrad.addColorStop(1, '#854d0e');
    c.fillStyle = rGrad;
    roundRect(c, dLeft + 4, dTop + 8, 11, dBot - dTop - 16, 5); c.fill();

    const rightRailX = dRight - 10;
    const gripWorldY = 308;
    c.fillStyle = '#334155';
    c.fillRect(dRight - 10, dTop + 18, 12, 10); c.fillRect(dRight - 10, dBot - 30, 12, 10);
    const rrGrad = c.createLinearGradient(dRight - 16, 0, dRight - 4, 0);
    rrGrad.addColorStop(0, '#a16207'); rrGrad.addColorStop(0.4, '#fef08a'); rrGrad.addColorStop(1, '#854d0e');
    c.fillStyle = rrGrad;
    roundRect(c, dRight - 16, dTop + 8, 12, dBot - dTop - 16, 6); c.fill();

    if (uncleOpts !== false) {
      drawUncle(c, {
        x: uncleX, y: dBot - 5, expr: uncleExpr, lean: uncleLean,
        hasKulhad: uncleHasKulhad, kulhadSlosh: uncleKulhadSlosh,
        noteWave: uncleNoteWave, railWorldX: rightRailX, railWorldY: gripWorldY,
        t, ...(uncleOpts || {})
      });
      c.fillStyle = (uncleOpts && uncleOpts.skinHex) || '#df8d50';
      for (let f = 0; f < 4; f++) {
        roundRect(c, rightRailX - 8, gripWorldY - 14 + f * 8.2, 18, 7.6, 3.6); c.fill();
      }
    }

    if (speedNorm > 0.1) {
      c.save();
      c.globalAlpha = speedNorm * 0.52;
      c.strokeStyle = '#ffffff'; c.lineCap = 'round';
      for (let i = 0; i < 8; i++) {
        const y = 175 + i * 38;
        const sx = ((i * 210 - worldX * 1.9) % (W + 300) + W + 300) % (W + 300) - 150;
        c.lineWidth = (i % 2 === 0) ? 2.5 : 4;
        c.beginPath(); c.moveTo(sx, y); c.lineTo(sx - 80 - speedNorm * 110, y); c.stroke();
      }
      c.restore();
    }
    c.restore();
  }

  function drawPlatformFloor(c, worldX = 0, speedNorm = 0, showShadows = true) {
    const pGrad = c.createLinearGradient(0, 482, 0, H);
    pGrad.addColorStop(0, '#64748b');
    pGrad.addColorStop(0.28, '#475569');
    pGrad.addColorStop(0.75, '#334155');
    pGrad.addColorStop(1, '#1e293b');
    c.fillStyle = pGrad;
    c.fillRect(0, 482, W, H - 482);

    c.fillStyle = '#94a3b8'; c.fillRect(0, 482, W, 12);

    const tileW = 128;
    const tOff = -((worldX) % tileW + tileW) % tileW;
    c.strokeStyle = 'rgba(15, 23, 42, 0.34)'; c.lineWidth = 2;
    for (let tx = tOff; tx < W + tileW; tx += tileW) {
      c.beginPath();
      c.moveTo(tx, 494);
      const splay = (tx - W * 0.5) * 0.14;
      c.lineTo(tx + splay, H);
      c.stroke();
    }
    [536, 598, 668].forEach((hy) => { c.beginPath(); c.moveTo(0, hy); c.lineTo(W, hy); c.stroke(); });

    const lampStep = 320;
    const lOff = -((worldX * 0.92) % lampStep + lampStep) % lampStep;
    for (let lx = lOff - lampStep + 160; lx < W + lampStep; lx += lampStep) {
      const pool = c.createRadialGradient(lx, 560, 12, lx, 560, 150);
      pool.addColorStop(0, 'rgba(253, 224, 71, 0.12)');
      pool.addColorStop(1, 'rgba(253, 224, 71, 0)');
      c.fillStyle = pool;
      c.beginPath(); c.ellipse(lx, 560, 150, 56, 0, 0, Math.PI * 2); c.fill();
    }

    c.fillStyle = '#facc15'; c.fillRect(0, 498, W, 18);
    c.fillStyle = '#fef08a'; c.fillRect(0, 498, W, 3);
    c.fillStyle = '#ca8a04';
    const dotStep = 32;
    const dOff = -((worldX) % dotStep + dotStep) % dotStep;
    for (let dx = dOff; dx < W + dotStep; dx += dotStep) {
      c.beginPath(); c.arc(dx, 504, 2.2, 0, Math.PI * 2); c.arc(dx, 511, 2.2, 0, Math.PI * 2); c.fill();
    }

    const benchStep = 760;
    const bOff = -((worldX) % benchStep + benchStep) % benchStep;
    for (let bx = bOff - benchStep + 110; bx < W + benchStep; bx += benchStep) {
      if (showShadows) {
        c.fillStyle = 'rgba(0,0,0,0.32)';
        c.beginPath(); c.ellipse(bx + 54, 534, 62, 6, 0, 0, Math.PI * 2); c.fill();
      }
      c.fillStyle = '#1e293b';
      c.fillRect(bx + 12, 514, 7, 20); c.fillRect(bx + 90, 514, 7, 20);
      c.fillStyle = '#475569';
      roundRect(c, bx, 508, 108, 8, 3); c.fill();
      roundRect(c, bx, 496, 108, 9, 3); c.fill();
      c.fillStyle = '#0f766e';
      roundRect(c, bx + 122, 496, 22, 34, 5); c.fill();
      c.fillStyle = '#111827';
      roundRect(c, bx + 124, 493, 18, 5, 2); c.fill();
    }

    if (speedNorm > 0.15) {
      c.save();
      c.globalAlpha = speedNorm * 0.38;
      c.strokeStyle = '#e2e8f0'; c.lineWidth = 2.4;
      for (let i = 0; i < 6; i++) {
        const y = 656 + i * 10;
        const sx = ((i * 250 - worldX * 2.1) % (W + 300) + W + 300) % (W + 300) - 150;
        c.beginPath(); c.moveTo(sx, y); c.lineTo(sx - 90 - speedNorm * 100, y); c.stroke();
      }
      c.restore();
    }
  }

  // =========================================================================
  // ADDITIONAL VOLUMETRIC ENVIRONMENTS IN IDENTICAL VISUAL STYLE
  // =========================================================================
  function drawVolumetricBackdropEnv(c, env, worldX, lt, timeOfDay = 'night') {
    const isDay = timeOfDay === 'day';
    const skyG = c.createLinearGradient(0, 0, 0, 490);
    if (isDay) {
      skyG.addColorStop(0, '#0284c7'); skyG.addColorStop(0.55, '#38bdf8'); skyG.addColorStop(1, '#bae6fd');
    } else {
      skyG.addColorStop(0, '#061026'); skyG.addColorStop(0.55, '#132750'); skyG.addColorStop(1, '#233f73');
    }
    c.fillStyle = skyG; c.fillRect(0, 0, W, 490);

    if (env === 'park' || env === 'forest' || env === 'mountains' || env === 'village') {
      // Glowing Sun or Moon
      const orbX = 240, orbY = 120;
      const orbG = c.createRadialGradient(orbX, orbY, 12, orbX, orbY, 140);
      orbG.addColorStop(0, isDay ? 'rgba(254,240,138,0.95)' : 'rgba(226,232,240,0.88)');
      orbG.addColorStop(1, 'rgba(254,240,138,0)');
      c.fillStyle = orbG; c.beginPath(); c.arc(orbX, orbY, 140, 0, Math.PI * 2); c.fill();

      // Ground
      const gGrad = c.createLinearGradient(0, 480, 0, H);
      gGrad.addColorStop(0, isDay ? '#22c55e' : '#14532d');
      gGrad.addColorStop(1, isDay ? '#15803d' : '#052e16');
      c.fillStyle = gGrad; c.fillRect(0, 480, W, H - 480);

      // Stone pathway
      c.fillStyle = '#475569'; c.fillRect(0, 560, W, 110);
      c.fillStyle = '#64748b'; c.fillRect(0, 560, W, 8);

      // Volumetric Trees
      [140, 420, 860, 1120].forEach((tx, idx) => {
        const bx = ((tx - worldX * 0.4) % (W + 240) + W + 240) % (W + 240) - 120;
        const tG = c.createLinearGradient(bx - 18, 0, bx + 18, 0);
        tG.addColorStop(0, '#92400e'); tG.addColorStop(1, '#451a03');
        c.fillStyle = tG; roundRect(c, bx - 16, 310, 32, 185, 8); c.fill();
        const cG = c.createRadialGradient(bx - 18, 250, 12, bx, 280, 115);
        cG.addColorStop(0, isDay ? '#4ade80' : '#16a34a');
        cG.addColorStop(1, isDay ? '#15803d' : '#064e3b');
        c.fillStyle = cG;
        c.beginPath(); c.arc(bx, 285, 92 + (idx % 2) * 14, 0, Math.PI * 2); c.fill();
        c.beginPath(); c.arc(bx - 56, 315, 58, 0, Math.PI * 2); c.fill();
        c.beginPath(); c.arc(bx + 56, 315, 58, 0, Math.PI * 2); c.fill();
      });
    } else if (['house', 'office', 'school', 'restaurant', 'hospital', 'shopping_mall'].includes(env)) {
      const wGrad = c.createLinearGradient(0, 0, 0, 490);
      wGrad.addColorStop(0, env === 'hospital' ? '#dbeafe' : (env === 'office' ? '#e2e8f0' : '#fef3c7'));
      wGrad.addColorStop(1, env === 'hospital' ? '#93c5fd' : (env === 'office' ? '#94a3b8' : '#fde68a'));
      c.fillStyle = wGrad; c.fillRect(0, 0, W, 490);
      // Wainscoting + Window
      c.fillStyle = '#334155'; c.fillRect(0, 390, W, 100);
      c.fillStyle = '#0f172a'; roundRect(c, 160, 110, 260, 190, 12); c.fill();
      c.fillStyle = isDay ? '#7dd3fc' : '#1e3a8a'; roundRect(c, 172, 122, 236, 166, 8); c.fill();
      if (env === 'school') {
        c.fillStyle = '#065f46'; roundRect(c, 520, 105, 480, 210, 10); c.fill();
        c.strokeStyle = '#78350f'; c.lineWidth = 10; c.stroke();
      } else if (env === 'office') {
        c.fillStyle = '#78350f'; roundRect(c, 680, 390, 340, 120, 10); c.fill();
        c.fillStyle = '#cbd5e1'; roundRect(c, 780, 330, 110, 60, 6); c.fill();
      }
      const fGrad = c.createLinearGradient(0, 490, 0, H);
      fGrad.addColorStop(0, '#92400e'); fGrad.addColorStop(1, '#451a03');
      c.fillStyle = fGrad; c.fillRect(0, 490, W, H - 490);
    } else {
      // Street / Neon City / Alley / Tea Stall
      [110, 380, 690, 980].forEach((bx, idx) => {
        const bCol = ['#1e293b', '#334155', '#1e3a8a', '#312e81'][idx % 4];
        c.fillStyle = bCol;
        roundRect(c, bx, 120 + (idx % 2) * 40, 230, 370, 8); c.fill();
        for (let wy = 160; wy < 410; wy += 58) {
          for (let wx = bx + 26; wx < bx + 190; wx += 54) {
            c.fillStyle = ((wx + wy) % 3 === 0) ? '#fde047' : '#38bdf8';
            roundRect(c, wx, wy, 32, 36, 4); c.fill();
          }
        }
      });
      if (env === 'tea_stall' || env === 'chai_stall') {
        c.fillStyle = '#b45309'; roundRect(c, 840, 360, 280, 130, 10); c.fill();
        c.fillStyle = '#dc2626'; roundRect(c, 820, 240, 320, 38, 8); c.fill();
        drawKulhad(c, 920, 340, 1.0, 0, true, 0);
        drawKulhad(c, 975, 340, 1.0, 0, true, 0);
      }
      drawPlatformFloor(c, worldX, 0.2, true);
    }
  }

  // =========================================================================
  // UNIFIED SCENE RENDERER (ADAPTS TO 16:9, 9:16, 1:1, 4:5 CLEANLY)
  // =========================================================================
  function renderVolumetricCartoonScene(ctx, sceneCfg = {}, lt = 0, stateArg = {}) {
    if (!ctx) return;
    const cw = (ctx.canvas && ctx.canvas.width) ? ctx.canvas.width : 360;
    const ch = (ctx.canvas && ctx.canvas.height) ? ctx.canvas.height : 640;
    // Detect virtual coordinate scale if ctx already transformed to 360x640 vs native pixel width
    const targetW = sceneCfg.virtualW || ((cw === 360 && ch === 640) ? 360 : (cw / (stateArg.scale || 1)));
    const targetH = sceneCfg.virtualH || ((cw === 360 && ch === 640) ? 640 : (ch / (stateArg.scale || 1)));
    const drawW = targetW > 0 ? targetW : 360;
    const drawH = targetH > 0 ? targetH : 640;

    const dur = Math.max(0.25, Number(sceneCfg.duration) || 4.0);
    const u = clamp(lt / dur, 0, 1);
    const env = String(sceneCfg.env || sceneCfg.location || 'railway_station').toLowerCase();
    const isRailway = /railway|station|train|metro|platform/.test(env);
    const isMoving = /moving_train|chase|running_train/.test(env) || Boolean(sceneCfg.movingTrain);
    const worldX = isMoving ? (lt * 460) : (lt * 85);
    const speedNorm = isMoving ? 0.85 : 0.15;

    ctx.save();
    // Uniform scale mapping H=720 world into drawH, centered horizontally around active action x=700!
    const sc = drawH / H;
    const focusX = (drawW / sc) < W ? 680 : W * 0.5;
    const offsetX = (drawW * 0.5) - focusX * sc;
    ctx.fillStyle = '#091224';
    ctx.fillRect(0, 0, drawW, drawH);
    ctx.translate(offsetX, 0);
    ctx.scale(sc, sc);

    // Paint extended left/right wings so portrait/wide never shows dark bars
    ctx.save();
    ctx.fillStyle = '#162544';
    ctx.fillRect(-600, 0, W + 1200, 482);
    ctx.fillStyle = '#334155';
    ctx.fillRect(-600, 482, W + 1200, H - 482);
    ctx.restore();

    const actors = Array.isArray(sceneCfg.actors) ? sceneCfg.actors : [];
    const charCatalog = (stateArg && stateArg.characters) || sceneCfg.characters || {};
    const a1 = actors[0] || {};
    const a2 = actors[1] || null;
    const c1Def = a1.charDef || charCatalog[a1.id] || {};
    const c2Def = a2 ? (a2.charDef || charCatalog[a2.id] || {}) : null;
    const c1Pal = c1Def.palette || c1Def || {};
    const c2Pal = c2Def ? (c2Def.palette || c2Def || {}) : {};

    const p1Pose = String(a1.pose || 'runWithTray').toLowerCase();
    const boyGait = p1Pose.includes('run') || p1Pose === 'chase' ? 'run'
      : (p1Pose.includes('walk') ? 'walk'
      : (p1Pose === 'jump' ? 'jump' : 'still'));
    const boyExpr = (a1.emotion === 'scared' || a1.emotion === 'panic' || a1.emotion === 'angry' || a1.emotion === 'crying') ? 'panic' : 'happy';
    const hasTray = (a1.prop === 'chaiTray' || p1Pose === 'runwithtray' || p1Pose === 'holdtray') ? 3 : 0;

    // 1. Background + Metro Coach / Environment
    if (isRailway) {
      drawStationTopAndLights(ctx, worldX, speedNorm, sceneCfg.stationEng || 'NEW DELHI');
      const uncleOpts = c2Def ? {
        sweaterHex: c2Pal.top || '#059669',
        pantsHex: c2Pal.bottom || c2Pal.hem || '#d6c7a9',
        skinHex: c2Pal.skin || '#df8d50',
        hasGlasses: true,
        hasMoustache: true,
        isSpeaking: Boolean(stateArg && stateArg.isSpeaking && a2 && a2.isSpeaker)
      } : false;
      const uPose = a2 ? String(a2.pose || '').toLowerCase() : '';
      const uInTrain = !a2 || uPose === 'leanout' || isMoving || isRailway;
      drawMetroCoach(ctx, {
        worldX, speedNorm,
        doorOpen: isMoving ? 0.58 : 1.0,
        doorWarnBlink: isMoving,
        uncleX: 874, uncleY: 477,
        uncleExpr: (a2 && (a2.emotion === 'scared' || a2.emotion === 'panic' || a2.emotion === 'angry')) ? 'panic' : 'happy',
        uncleLean: isMoving ? 15 : 8,
        uncleHasKulhad: isMoving,
        uncleKulhadSlosh: isMoving ? Math.sin(lt * 15) * 0.8 : 0,
        uncleNoteWave: isMoving ? 1.0 : 0.0,
        t: lt, showShadows: true,
        stationName: sceneCfg.stationEng || 'NEW DELHI',
        uncleOpts: uInTrain ? uncleOpts : false
      });
      drawPlatformFloor(ctx, worldX, speedNorm, true);
      if (sceneCfg.includeCrowd !== false) {
        const sorted = PASSENGERS.slice().sort((a, b) => a.y - b.y);
        for (let i = 0; i < sorted.length; i++) {
          drawPassenger(ctx, sorted[i], worldX, lt, isMoving, true);
        }
      }
      // If Uncle is chasing ON the platform instead of inside the train door:
      if (a2 && !uInTrain) {
        drawUncle(ctx, {
          x: lerp(420, 510, u), y: 642, expr: a2.emotion === 'angry' ? 'angry' : 'panic',
          lean: 12, hasStick: a2.prop === 'stick', railWorldX: 560, railWorldY: 480,
          t: lt, sweaterHex: c2Pal.top || '#059669', pantsHex: c2Pal.bottom || '#d6c7a9', skinHex: c2Pal.skin || '#df8d50'
        });
      }
    } else {
      drawVolumetricBackdropEnv(ctx, env, worldX, lt, sceneCfg.timeOfDay || 'night');
      if (a2) {
        drawUncle(ctx, {
          x: 840, y: 642, expr: a2.emotion === 'angry' ? 'angry' : (a2.emotion === 'scared' ? 'panic' : 'happy'),
          lean: 6, hasStick: a2.prop === 'stick', railWorldX: 900, railWorldY: 480,
          t: lt, sweaterHex: c2Pal.top || '#059669', pantsHex: c2Pal.bottom || '#d6c7a9', skinHex: c2Pal.skin || '#df8d50',
          isSpeaking: Boolean(stateArg && stateArg.isSpeaking && a2.isSpeaker)
        });
      }
    }

    // 2. Hero Character (Chai Boy / Lead) with exact volumetric FK kinematics & sneakers
    const startX = (a1.startPos && typeof a1.startPos[0] === 'number') ? (600 + a1.startPos[0] * 180) : 520;
    const endX = (a1.endPos && typeof a1.endPos[0] === 'number') ? (600 + a1.endPos[0] * 180) : 640;
    const boyX = (boyGait === 'still') ? 610 : lerp(startX, endX, u);
    const boyPhase = ((lt * (boyGait === 'run' ? 1.55 : 0.96)) % 1);
    const traits1 = Array.isArray(c1Def.traits) ? c1Def.traits.map(t => String(t).toLowerCase()) : [];

    drawChaiBoy(ctx, {
      x: boyX,
      groundY: 646,
      gaitMode: boyGait,
      phase01: boyPhase,
      expr: boyExpr,
      reachAmt: boyGait === 'run' ? 0.95 : 0.15,
      trayCount: hasTray,
      trayRaise: 0,
      sloshStrength: boyGait === 'run' ? 0.9 : 0.15,
      dustActive: boyGait === 'run',
      t: lt,
      hoodieHex: c1Pal.top || '#1d4ed8',
      pantsHex: c1Pal.bottom || c1Pal.hem || '#334155',
      skinHex: c1Pal.skin || '#e99e63',
      shoeHex: c1Pal.shoe || '#dc2626',
      hairHex: c1Pal.hair || '#182138',
      hasGlasses: traits1.includes('glasses'),
      isGirl: traits1.includes('long_hair') || traits1.includes('saree') || traits1.includes('bun'),
      isSpeaking: Boolean(stateArg && stateArg.isSpeaking && (a1.isSpeaker !== false))
    });

    ctx.restore();
  }

  return {
    W,
    H,
    WALK_RIGHT_POSES,
    RUN_RIGHT_POSES,
    sampleGait,
    solveLegRightFK,
    drawHumanSneakerRight,
    drawLeatherShoeLeft,
    drawKulhad,
    drawPassenger,
    drawStationTopAndLights,
    drawMetroCoach,
    drawUncle,
    drawChaiBoy,
    drawPlatformFloor,
    drawVolumetricBackdropEnv,
    renderVolumetricCartoonScene
  };
});
