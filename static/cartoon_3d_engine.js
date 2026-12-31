/**
 * Modular 3D Cartoon PBR Engine (WebGL2 + Shadow Mapping + Subsurface Wrap + Procedural Textures)
 * Designed for genuine 3D animated storytelling in 9:16, 16:9, 1:1, and 4:5 formats.
 * Zero external dependencies — runs in sandboxed preview iframes and WebCodecs export.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.Cartoon3DEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // =========================================================================
  // 1. 3D MATH & HIERARCHICAL TRANSFORM UTILITIES
  // =========================================================================
  const Math3D = {
    clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); },
    lerp(a, b, f) { return a + (b - a) * f; },
    smoothstep(e0, e1, x) {
      const u = Math.max(0, Math.min(1, (x - e0) / ((e1 - e0) || 1)));
      return u * u * (3 - 2 * u);
    },
    easeInOut(t) {
      const u = Math.max(0, Math.min(1, t));
      return u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) * 0.5;
    },
    mat4Identity() {
      const m = new Float32Array(16);
      m[0] = m[5] = m[10] = m[15] = 1;
      return m;
    },
    mat4Multiply(a, b) {
      const o = new Float32Array(16);
      for (let c = 0; c < 4; c++) {
        const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
        o[c * 4 + 0] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
        o[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
        o[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
        o[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
      }
      return o;
    },
    mat4Perspective(fovRad, aspect, near, far) {
      const f = 1 / Math.tan(fovRad * 0.5);
      const nf = 1 / (near - far);
      const m = new Float32Array(16);
      m[0] = f / (aspect || 1);
      m[5] = f;
      m[10] = (far + near) * nf;
      m[11] = -1;
      m[14] = 2 * far * near * nf;
      return m;
    },
    mat4Ortho(left, right, bottom, top, near, far) {
      const m = new Float32Array(16);
      const lr = 1 / (left - right), bt = 1 / (bottom - top), nf = 1 / (near - far);
      m[0] = -2 * lr;
      m[5] = -2 * bt;
      m[10] = 2 * nf;
      m[12] = (left + right) * lr;
      m[13] = (top + bottom) * bt;
      m[14] = (far + near) * nf;
      m[15] = 1;
      return m;
    },
    mat4LookAt(eye, target, up) {
      let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
      const zLen = Math.hypot(zx, zy, zz) || 1;
      zx /= zLen; zy /= zLen; zz /= zLen;
      let xx = up[1] * zz - up[2] * zy;
      let xy = up[2] * zx - up[0] * zz;
      let xz = up[0] * zy - up[1] * zx;
      const xLen = Math.hypot(xx, xy, xz) || 1;
      xx /= xLen; xy /= xLen; xz /= xLen;
      const yx = zy * xz - zz * xy;
      const yy = zz * xx - zx * xz;
      const yz = zx * xy - zy * xx;
      const m = new Float32Array(16);
      m[0] = xx; m[1] = yx; m[2] = zx; m[3] = 0;
      m[4] = xy; m[5] = yy; m[6] = zy; m[7] = 0;
      m[8] = xz; m[9] = yz; m[10] = zz; m[11] = 0;
      m[12] = -(xx * eye[0] + xy * eye[1] + xz * eye[2]);
      m[13] = -(yx * eye[0] + yy * eye[1] + yz * eye[2]);
      m[14] = -(zx * eye[0] + zy * eye[1] + zz * eye[2]);
      m[15] = 1;
      return m;
    },
    mat4TRS(pos, rotX, rotY, rotZ, scale) {
      const cx = Math.cos(rotX || 0), sx = Math.sin(rotX || 0);
      const cy = Math.cos(rotY || 0), sy = Math.sin(rotY || 0);
      const cz = Math.cos(rotZ || 0), sz = Math.sin(rotZ || 0);
      // Intrinsic Y * X * Z order (clean character yaw -> pitch -> roll)
      const r00 = cy * cz + sy * sx * sz;
      const r01 = cx * sz;
      const r02 = -sy * cz + cy * sx * sz;
      const r10 = -cy * sz + sy * sx * cz;
      const r11 = cx * cz;
      const r12 = sy * sz + cy * sx * cz;
      const r20 = sy * cx;
      const r21 = -sx;
      const r22 = cy * cx;
      const s = Array.isArray(scale) ? scale : [scale || 1, scale || 1, scale || 1];
      const m = new Float32Array(16);
      m[0] = r00 * s[0]; m[1] = r01 * s[0]; m[2] = r02 * s[0]; m[3] = 0;
      m[4] = r10 * s[1]; m[5] = r11 * s[1]; m[6] = r12 * s[1]; m[7] = 0;
      m[8] = r20 * s[2]; m[9] = r21 * s[2]; m[10] = r22 * s[2]; m[11] = 0;
      m[12] = (pos && pos[0]) || 0;
      m[13] = (pos && pos[1]) || 0;
      m[14] = (pos && pos[2]) || 0;
      m[15] = 1;
      return m;
    },
    hexToRgb01(hex, fallback = [0.85, 0.65, 0.50]) {
      if (Array.isArray(hex)) return [hex[0] ?? fallback[0], hex[1] ?? fallback[1], hex[2] ?? fallback[2]];
      const s = String(hex || '').trim();
      const m = s.match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i);
      if (!m) return fallback;
      let h = m[1];
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      return [
        parseInt(h.slice(0, 2), 16) / 255,
        parseInt(h.slice(2, 4), 16) / 255,
        parseInt(h.slice(4, 6), 16) / 255
      ];
    },
    tintRgb(rgb, factor) {
      return [
        Math.max(0, Math.min(1, rgb[0] * factor)),
        Math.max(0, Math.min(1, rgb[1] * factor)),
        Math.max(0, Math.min(1, rgb[2] * factor))
      ];
    }
  };

  // =========================================================================
  // 2. HIERARCHICAL SKELETAL RIG NODE
  // =========================================================================
  class BoneNode {
    constructor(name, parent = null, opts = {}) {
      this.name = name;
      this.parent = parent;
      this.children = [];
      if (parent) parent.children.push(this);
      this.pos = opts.pos ? opts.pos.slice() : [0, 0, 0];
      this.rot = opts.rot ? opts.rot.slice() : [0, 0, 0]; // [rx, ry, rz]
      this.scale = opts.scale ? opts.scale.slice() : [1, 1, 1];
      this.localMatrix = Math3D.mat4Identity();
      this.worldMatrix = Math3D.mat4Identity();
    }
    updateWorldMatrix(parentWorld = null) {
      this.localMatrix = Math3D.mat4TRS(this.pos, this.rot[0], this.rot[1], this.rot[2], this.scale);
      this.worldMatrix = parentWorld
        ? Math3D.mat4Multiply(parentWorld, this.localMatrix)
        : this.localMatrix;
      for (let i = 0; i < this.children.length; i++) {
        this.children[i].updateWorldMatrix(this.worldMatrix);
      }
    }
  }

  // =========================================================================
  // 3. PROCEDURAL GEOMETRY / MESH BUILDER
  // =========================================================================
  function computeNormals(pos, idx) {
    const norm = new Float32Array(pos.length);
    for (let i = 0; i < idx.length; i += 3) {
      const ia = idx[i] * 3, ib = idx[i + 1] * 3, ic = idx[i + 2] * 3;
      const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
      const bx = pos[ib] - ax, by = pos[ib + 1] - ay, bz = pos[ib + 2] - az;
      const cx = pos[ic] - ax, cy = pos[ic + 1] - ay, cz = pos[ic + 2] - az;
      const nx = by * cz - bz * cy, ny = bz * cx - bx * cz, nz = bx * cy - by * cx;
      norm[ia] += nx; norm[ia + 1] += ny; norm[ia + 2] += nz;
      norm[ib] += nx; norm[ib + 1] += ny; norm[ib + 2] += nz;
      norm[ic] += nx; norm[ic + 1] += ny; norm[ic + 2] += nz;
    }
    for (let i = 0; i < norm.length; i += 3) {
      const len = Math.hypot(norm[i], norm[i + 1], norm[i + 2]) || 1;
      norm[i] /= len; norm[i + 1] /= len; norm[i + 2] /= len;
    }
    return norm;
  }

  const MeshBuilder = {
    createBox(w = 1, h = 1, d = 1, uvScaleX = 1, uvScaleY = 1) {
      const hw = w * 0.5, hh = h * 0.5, hd = d * 0.5;
      const faces = [
        [[hw, -hh, hd], [hw, hh, hd], [-hw, hh, hd], [-hw, -hh, hd], [0, 0, 1]],
        [[-hw, -hh, -hd], [-hw, hh, -hd], [hw, hh, -hd], [hw, -hh, -hd], [0, 0, -1]],
        [[-hw, hh, hd], [hw, hh, hd], [hw, hh, -hd], [-hw, hh, -hd], [0, 1, 0]],
        [[-hw, -hh, -hd], [hw, -hh, -hd], [hw, -hh, hd], [-hw, -hh, hd], [0, -1, 0]],
        [[hw, -hh, -hd], [hw, hh, -hd], [hw, hh, hd], [hw, -hh, hd], [1, 0, 0]],
        [[-hw, -hh, hd], [-hw, hh, hd], [-hw, hh, -hd], [-hw, -hh, -hd], [-1, 0, 0]]
      ];
      const pos = [], norm = [], uv = [], idx = [];
      let base = 0;
      for (const [p0, p1, p2, p3, n] of faces) {
        pos.push(...p0, ...p1, ...p2, ...p3);
        for (let k = 0; k < 4; k++) norm.push(...n);
        uv.push(0, 0, 0, uvScaleY, uvScaleX, uvScaleY, uvScaleX, 0);
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
        base += 4;
      }
      return {
        positions: new Float32Array(pos),
        normals: new Float32Array(norm),
        uvs: new Float32Array(uv),
        indices: new Uint16Array(idx)
      };
    },

    createPlane(w = 1, d = 1, uvScaleX = 1, uvScaleZ = 1) {
      const hw = w * 0.5, hd = d * 0.5;
      return {
        positions: new Float32Array([-hw, 0, hd, hw, 0, hd, hw, 0, -hd, -hw, 0, -hd]),
        normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
        uvs: new Float32Array([0, uvScaleZ, uvScaleX, uvScaleZ, uvScaleX, 0, 0, 0]),
        indices: new Uint16Array([0, 1, 2, 0, 2, 3])
      };
    },

    createSphere(latSegs = 18, lonSegs = 24, rx = 0.5, ry = 0.5, rz = 0.5) {
      const pos = [], norm = [], uv = [], idx = [];
      for (let y = 0; y <= latSegs; y++) {
        const v = y / latSegs, phi = v * Math.PI;
        const sp = Math.sin(phi), cp = Math.cos(phi);
        for (let x = 0; x <= lonSegs; x++) {
          const u = x / lonSegs, th = u * Math.PI * 2;
          const st = Math.sin(th), ct = Math.cos(th);
          const nx = sp * ct, ny = cp, nz = sp * st;
          pos.push(nx * rx, ny * ry, nz * rz);
          const invLen = 1 / (Math.hypot(nx / rx, ny / ry, nz / rz) || 1);
          norm.push((nx / rx) * invLen, (ny / ry) * invLen, (nz / rz) * invLen);
          uv.push(u, v);
        }
      }
      const stride = lonSegs + 1;
      for (let y = 0; y < latSegs; y++) {
        for (let x = 0; x < lonSegs; x++) {
          const a = y * stride + x, b = a + stride;
          idx.push(a, a + 1, b, b, a + 1, b + 1);
        }
      }
      return {
        positions: new Float32Array(pos),
        normals: new Float32Array(norm),
        uvs: new Float32Array(uv),
        indices: new Uint16Array(idx)
      };
    },

    /**
     * Sculpted cute rounded cartoon head with soft chubby cheeks, subtle chin, and smooth cranium.
     */
    createSculptedHead(rx = 0.30, ry = 0.29, rz = 0.29, chubbiness = 1.0) {
      const lat = 22, lon = 28;
      const pos = [], uv = [], idx = [];
      for (let y = 0; y <= lat; y++) {
        const v = y / lat;
        const phi = v * Math.PI;
        const sp = Math.sin(phi), cp = Math.cos(phi);
        for (let x = 0; x <= lon; x++) {
          const u = x / lon;
          const th = u * Math.PI * 2;
          const st = Math.sin(th), ct = Math.cos(th);
          // Base sphere coordinates (forward face is +Z where st > 0)
          let px = sp * ct * rx;
          let py = cp * ry;
          let pz = sp * st * rz;
          // Slightly chubby lower cheeks (y < 0, front +Z)
          const lowerMask = Math.max(0, -cp) * Math.max(0, sp);
          const cheekBulge = lowerMask * (0.14 * chubbiness) * Math.abs(ct);
          const frontPad = Math.max(0, st) * lowerMask * (0.06 * chubbiness);
          px *= (1.0 + cheekBulge);
          pz += frontPad * rz;
          // Gentle temple flatten so brow/eyes sit naturally
          if (cp > 0.05 && cp < 0.5 && st > 0.5) {
            pz *= 0.96;
          }
          pos.push(px, py, pz);
          uv.push(u, v);
        }
      }
      const stride = lon + 1;
      for (let y = 0; y < lat; y++) {
        for (let x = 0; x < lon; x++) {
          const a = y * stride + x, b = a + stride;
          idx.push(a, a + 1, b, b, a + 1, b + 1);
        }
      }
      const pArr = new Float32Array(pos);
      const iArr = new Uint16Array(idx);
      return { positions: pArr, normals: computeNormals(pArr, iArr), uvs: new Float32Array(uv), indices: iArr };
    },

    /**
     * Smooth tapered capsule anchored from y=0 down to y=-height (or centered).
     */
    createCapsule(rTop = 0.08, rBot = 0.07, height = 0.35, segs = 14, centered = false) {
      const rings = [];
      const capSegs = 5;
      const yOffset = centered ? height * 0.5 : 0;
      for (let i = 0; i <= capSegs; i++) {
        const a = (i / capSegs) * (Math.PI * 0.5);
        rings.push({ y: yOffset + Math.cos(a) * rTop, r: Math.sin(a) * rTop });
      }
      const bodySteps = 4;
      for (let i = 1; i < bodySteps; i++) {
        const f = i / bodySteps;
        rings.push({ y: yOffset - f * height, r: rTop + (rBot - rTop) * f });
      }
      for (let i = 0; i <= capSegs; i++) {
        const a = (i / capSegs) * (Math.PI * 0.5);
        rings.push({ y: yOffset - height - Math.sin(a) * rBot, r: Math.cos(a) * rBot });
      }
      const pos = [], uv = [], idx = [];
      for (let r = 0; r < rings.length; r++) {
        const v = r / (rings.length - 1);
        for (let s = 0; s <= segs; s++) {
          const u = s / segs, th = u * Math.PI * 2;
          pos.push(Math.cos(th) * rings[r].r, rings[r].y, Math.sin(th) * rings[r].r);
          uv.push(u, v);
        }
      }
      const stride = segs + 1;
      for (let r = 0; r < rings.length - 1; r++) {
        for (let s = 0; s < segs; s++) {
          const a = r * stride + s, b = a + stride;
          idx.push(a, b, a + 1, b, b + 1, a + 1);
        }
      }
      const pArr = new Float32Array(pos);
      const iArr = new Uint16Array(idx);
      return { positions: pArr, normals: computeNormals(pArr, iArr), uvs: new Float32Array(uv), indices: iArr };
    },

    createCylinder(rTop = 0.5, rBot = 0.5, height = 1.0, segs = 18, capped = true) {
      const pos = [], norm = [], uv = [], idx = [];
      const hh = height * 0.5;
      const slope = (rBot - rTop) / (height || 1);
      for (let y = 0; y <= 1; y++) {
        const py = y === 0 ? hh : -hh;
        const r = y === 0 ? rTop : rBot;
        for (let s = 0; s <= segs; s++) {
          const u = s / segs, th = u * Math.PI * 2;
          const cx = Math.cos(th), cz = Math.sin(th);
          pos.push(cx * r, py, cz * r);
          const nLen = Math.hypot(cx, slope, cz) || 1;
          norm.push(cx / nLen, slope / nLen, cz / nLen);
          uv.push(u, y);
        }
      }
      const stride = segs + 1;
      for (let s = 0; s < segs; s++) {
        idx.push(s, s + stride, s + 1, s + 1, s + stride, s + stride + 1);
      }
      if (capped) {
        if (rTop > 0.001) {
          const tc = pos.length / 3;
          pos.push(0, hh, 0); norm.push(0, 1, 0); uv.push(0.5, 0.5);
          const ringStart = pos.length / 3;
          for (let s = 0; s <= segs; s++) {
            const th = (s / segs) * Math.PI * 2;
            pos.push(Math.cos(th) * rTop, hh, Math.sin(th) * rTop);
            norm.push(0, 1, 0); uv.push(0.5, 0.5);
          }
          for (let s = 0; s < segs; s++) idx.push(tc, ringStart + s + 1, ringStart + s);
        }
        if (rBot > 0.001) {
          const bc = pos.length / 3;
          pos.push(0, -hh, 0); norm.push(0, -1, 0); uv.push(0.5, 0.5);
          const ringStart = pos.length / 3;
          for (let s = 0; s <= segs; s++) {
            const th = (s / segs) * Math.PI * 2;
            pos.push(Math.cos(th) * rBot, -hh, Math.sin(th) * rBot);
            norm.push(0, -1, 0); uv.push(0.5, 0.5);
          }
          for (let s = 0; s < segs; s++) idx.push(bc, ringStart + s, ringStart + s + 1);
        }
      }
      return {
        positions: new Float32Array(pos),
        normals: new Float32Array(norm),
        uvs: new Float32Array(uv),
        indices: new Uint16Array(idx)
      };
    },

    createTorus(majorR = 0.2, minorR = 0.05, majorSegs = 22, minorSegs = 12) {
      const pos = [], norm = [], uv = [], idx = [];
      for (let j = 0; j <= majorSegs; j++) {
        const u = j / majorSegs, phi = u * Math.PI * 2;
        const cp = Math.cos(phi), sp = Math.sin(phi);
        for (let i = 0; i <= minorSegs; i++) {
          const v = i / minorSegs, th = v * Math.PI * 2;
          const ct = Math.cos(th), st = Math.sin(th);
          const r = majorR + minorR * ct;
          pos.push(r * cp, minorR * st, r * sp);
          norm.push(ct * cp, st, ct * sp);
          uv.push(u, v);
        }
      }
      const stride = minorSegs + 1;
      for (let j = 0; j < majorSegs; j++) {
        for (let i = 0; i < minorSegs; i++) {
          const a = j * stride + i, b = a + stride;
          idx.push(a, b, a + 1, b, b + 1, a + 1);
        }
      }
      return {
        positions: new Float32Array(pos),
        normals: new Float32Array(norm),
        uvs: new Float32Array(uv),
        indices: new Uint16Array(idx)
      };
    },

    createLathe(profilePts, segs = 20, pleats = 0, pleatAmp = 0.0) {
      const pos = [], uv = [], idx = [];
      for (let r = 0; r < profilePts.length; r++) {
        const [rad, y] = profilePts[r];
        const v = r / Math.max(1, profilePts.length - 1);
        for (let s = 0; s <= segs; s++) {
          const u = s / segs, th = u * Math.PI * 2;
          const pleat = pleats > 0 ? Math.sin(th * pleats) * pleatAmp * v : 0;
          const rr = Math.max(0.001, rad + pleat);
          pos.push(Math.cos(th) * rr, y, Math.sin(th) * rr);
          uv.push(u, v);
        }
      }
      const stride = segs + 1;
      for (let r = 0; r < profilePts.length - 1; r++) {
        for (let s = 0; s < segs; s++) {
          const a = r * stride + s, b = a + stride;
          idx.push(a, b, a + 1, b, b + 1, a + 1);
        }
      }
      const pArr = new Float32Array(pos);
      const iArr = new Uint16Array(idx);
      return { positions: pArr, normals: computeNormals(pArr, iArr), uvs: new Float32Array(uv), indices: iArr };
    },

    /**
     * Sculpted boy hair cap with scalloped cartoon bangs across forehead (+Z).
     */
    createCartoonHairCap(rx = 0.315, ry = 0.305, rz = 0.305) {
      const lat = 14, lon = 28;
      const pos = [], uv = [], idx = [];
      for (let y = 0; y <= lat; y++) {
        const v = y / lat;
        const phi = v * (Math.PI * 0.68); // top dome + back sides
        const sp = Math.sin(phi), cp = Math.cos(phi);
        for (let x = 0; x <= lon; x++) {
          const u = x / lon, th = u * Math.PI * 2;
          const st = Math.sin(th), ct = Math.cos(th);
          let modR = 1.0;
          // Scalloped fringe at front (+Z) near rim
          if (v > 0.65 && st > 0.15) {
            const bangWave = 0.04 * Math.sin(th * 9.0) * ((v - 0.65) / 0.35);
            modR += bangWave;
          }
          // Hair drops lower on back (-Z) and sides
          let yLift = 0.0;
          if (v > 0.5 && st > 0.25) {
            yLift = 0.08 * st * ((v - 0.5) / 0.5); // lifts forehead so eyes stay clear
          }
          pos.push(sp * ct * rx * modR, cp * ry + yLift, sp * st * rz * modR);
          uv.push(u, v);
        }
      }
      const stride = lon + 1;
      for (let y = 0; y < lat; y++) {
        for (let x = 0; x < lon; x++) {
          const a = y * stride + x, b = a + stride;
          idx.push(a, a + 1, b, b, a + 1, b + 1);
        }
      }
      const pArr = new Float32Array(pos);
      const iArr = new Uint16Array(idx);
      return { positions: pArr, normals: computeNormals(pArr, iArr), uvs: new Float32Array(uv), indices: iArr };
    },

    createQuad() {
      return {
        positions: new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]),
        normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
        uvs: new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]),
        indices: new Uint16Array([0, 1, 2, 0, 2, 3])
      };
    },

    createSkyDome(latSegs = 12, lonSegs = 20, radius = 36) {
      const pos = [], norm = [], uv = [], idx = [];
      for (let y = 0; y <= latSegs; y++) {
        const v = y / latSegs, phi = v * Math.PI;
        const sp = Math.sin(phi), cp = Math.cos(phi);
        for (let x = 0; x <= lonSegs; x++) {
          const u = x / lonSegs, th = u * Math.PI * 2;
          const nx = sp * Math.cos(th), ny = cp, nz = sp * Math.sin(th);
          pos.push(nx * radius, ny * radius, nz * radius);
          norm.push(-nx, -ny, -nz);
          uv.push(u, v);
        }
      }
      const stride = lonSegs + 1;
      for (let y = 0; y < latSegs; y++) {
        for (let x = 0; x < lonSegs; x++) {
          const a = y * stride + x, b = a + stride;
          idx.push(a, b, a + 1, b, b + 1, a + 1);
        }
      }
      return {
        positions: new Float32Array(pos),
        normals: new Float32Array(norm),
        uvs: new Float32Array(uv),
        indices: new Uint16Array(idx)
      };
    }
  };

  // =========================================================================
  // 4. PROCEDURAL PBR & STORYBOARD SIGNAGE TEXTURES
  // =========================================================================
  function makeCanvas(w, h, fn) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    fn(ctx, w, h);
    return c;
  }
  function hash2D(x, y) {
    const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
    return n - Math.floor(n);
  }

  const TextureFactory = {
    solidWhite() {
      return makeCanvas(4, 4, (ctx) => { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 4, 4); });
    },
    stationPlatformTiles() {
      return makeCanvas(512, 512, (ctx, s) => {
        ctx.fillStyle = '#475569';
        ctx.fillRect(0, 0, s, s);
        const step = 64;
        for (let y = 0; y < s; y += step) {
          for (let x = 0; x < s; x += step) {
            const h = hash2D(x, y);
            const v = Math.round(68 + h * 26);
            ctx.fillStyle = `rgb(${v},${v + 5},${v + 12})`;
            ctx.fillRect(x + 2, y + 2, step - 4, step - 4);
            if (h > 0.65) {
              ctx.fillStyle = 'rgba(148,163,184,0.18)';
              ctx.beginPath();
              ctx.ellipse(x + step * 0.5, y + step * 0.5, step * 0.34, step * 0.22, h * 2, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
        ctx.strokeStyle = 'rgba(15,23,42,0.45)';
        ctx.lineWidth = 3;
        for (let i = 0; i <= s; i += step) {
          ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, s); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(s, i); ctx.stroke();
        }
      });
    },
    trainCoachLivery(coachCode = 'S1') {
      return makeCanvas(512, 256, (ctx, w, h) => {
        // Classic Indian Railways ICF Blue-and-Cream Livery
        ctx.fillStyle = '#1e40af';
        ctx.fillRect(0, 0, w, h);
        // Upper roof band
        ctx.fillStyle = '#334155';
        ctx.fillRect(0, 0, w, 26);
        // Cream window stripe
        ctx.fillStyle = '#bae6fd';
        ctx.fillRect(0, 58, w, 98);
        // Thin accent red/yellow pinstripe
        ctx.fillStyle = '#facc15';
        ctx.fillRect(0, 156, w, 6);
        ctx.fillStyle = '#1d4ed8';
        ctx.fillRect(0, 162, w, 94);
        // Coach windows with warm glowing interior + window bars
        for (let i = 0; i < 4; i++) {
          const wx = 44 + i * 116;
          ctx.fillStyle = '#0f172a';
          ctx.fillRect(wx - 4, 70, 74, 72);
          const wg = ctx.createLinearGradient(wx, 74, wx, 138);
          wg.addColorStop(0, '#fef08a');
          wg.addColorStop(1, '#d97706');
          ctx.fillStyle = wg;
          ctx.fillRect(wx, 74, 66, 64);
          ctx.strokeStyle = '#1e293b';
          ctx.lineWidth = 3;
          for (let bar = 86; bar <= 126; bar += 12) {
            ctx.beginPath(); ctx.moveTo(wx, bar); ctx.lineTo(wx + 66, bar); ctx.stroke();
          }
        }
        // Coach code badge (S1)
        ctx.fillStyle = '#ffffff';
        ctx.font = '900 28px "Segoe UI", sans-serif';
        ctx.fillText(coachCode, 14, 48);
      });
    },
    stationSignboard(hindi = 'नई दिल्ली', eng = 'NEW DELHI') {
      return makeCanvas(512, 256, (ctx, w, h) => {
        ctx.fillStyle = '#facc15';
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = '#111827';
        ctx.lineWidth = 14;
        ctx.strokeRect(10, 10, w - 20, h - 20);
        ctx.fillStyle = '#0f172a';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '900 66px "Noto Sans Devanagari", "Segoe UI", sans-serif';
        ctx.fillText(hindi, w * 0.5, h * 0.36);
        ctx.font = '900 54px "Segoe UI", Arial, sans-serif';
        ctx.fillText(eng, w * 0.5, h * 0.72);
      });
    },
    digitalClock(timeStr = '21:45') {
      return makeCanvas(256, 128, (ctx, w, h) => {
        ctx.fillStyle = '#090d16';
        ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = '#334155';
        ctx.lineWidth = 8;
        ctx.strokeRect(4, 4, w - 8, h - 8);
        ctx.fillStyle = '#ef4444';
        ctx.shadowColor = '#ef4444';
        ctx.shadowBlur = 16;
        ctx.font = '900 72px monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(timeStr, w * 0.5, h * 0.54);
      });
    },
    fabricKnit() {
      return makeCanvas(128, 128, (ctx, s) => {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, s, s);
        for (let y = 0; y < s; y += 4) {
          for (let x = 0; x < s; x += 4) {
            const v = 232 + Math.round(hash2D(x, y) * 23);
            ctx.fillStyle = `rgb(${v},${v},${v})`;
            ctx.fillRect(x, y, 3, 3);
          }
        }
      });
    },
    brickWall() {
      return makeCanvas(256, 256, (ctx, s) => {
        ctx.fillStyle = '#6c5247';
        ctx.fillRect(0, 0, s, s);
        const rows = 8, cols = 4, bh = s / rows, bw = s / cols;
        for (let r = 0; r < rows; r++) {
          const off = (r % 2) * (bw * 0.5);
          for (let c = -1; c <= cols; c++) {
            const h = hash2D(c + r * 7, r);
            const R = Math.round(108 + (h - 0.5) * 32);
            const G = Math.round(80 + (h - 0.5) * 24);
            const B = Math.round(70 + (h - 0.5) * 20);
            ctx.fillStyle = `rgb(${R},${G},${B})`;
            ctx.fillRect(c * bw + off + 2, r * bh + 2, bw - 4, bh - 4);
          }
        }
      });
    },
    woodPlanks() {
      return makeCanvas(256, 256, (ctx, s) => {
        ctx.fillStyle = '#78350f';
        ctx.fillRect(0, 0, s, s);
        for (let y = 0; y < s; y += 32) {
          const h = hash2D(y, 13);
          ctx.fillStyle = `rgb(${115 + Math.round(h * 28)}, ${58 + Math.round(h * 18)}, ${20 + Math.round(h * 10)})`;
          ctx.fillRect(0, y + 1, s, 30);
          ctx.strokeStyle = 'rgba(30,14,4,0.35)';
          ctx.beginPath(); ctx.moveTo(0, y + 12); ctx.lineTo(s, y + 14); ctx.stroke();
        }
      });
    },
    grassGround() {
      return makeCanvas(256, 256, (ctx, s) => {
        ctx.fillStyle = '#3f8f33';
        ctx.fillRect(0, 0, s, s);
        for (let i = 0; i < 650; i++) {
          const x = hash2D(i, 3) * s, y = hash2D(i, 9) * s;
          ctx.fillStyle = i % 2 === 0 ? 'rgba(134,239,172,0.20)' : 'rgba(21,128,61,0.32)';
          ctx.fillRect(x, y, 4, 9);
        }
      });
    },
    asphaltRoad() {
      return makeCanvas(256, 256, (ctx, s) => {
        ctx.fillStyle = '#334155';
        ctx.fillRect(0, 0, s, s);
        for (let i = 0; i < 900; i++) {
          const x = hash2D(i, 11) * s, y = hash2D(i, 29) * s;
          const v = 40 + Math.round(hash2D(i, 5) * 35);
          ctx.fillStyle = `rgb(${v},${v + 4},${v + 10})`;
          ctx.fillRect(x, y, 2, 2);
        }
        ctx.fillStyle = '#facc15';
        ctx.fillRect(s * 0.48, 12, s * 0.04, 96);
        ctx.fillRect(s * 0.48, 144, s * 0.04, 96);
      });
    },
    snackStallFront() {
      return makeCanvas(256, 256, (ctx, s) => {
        ctx.fillStyle = '#1e3a8a';
        ctx.fillRect(0, 0, s, s);
        const colors = ['#ef4444', '#facc15', '#22c55e', '#f97316', '#38bdf8'];
        for (let r = 0; r < 3; r++) {
          for (let c = 0; c < 5; c++) {
            ctx.fillStyle = colors[(r * 5 + c) % colors.length];
            ctx.fillRect(14 + c * 46, 18 + r * 52, 36, 40);
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(20 + c * 46, 26 + r * 52, 24, 10);
          }
        }
        ctx.fillStyle = '#0ea5e9';
        ctx.fillRect(0, 180, s, 76);
        ctx.fillStyle = '#bae6fd';
        for (let c = 0; c < 6; c++) ctx.fillRect(16 + c * 38, 192, 20, 48);
      });
    },
    skyGradient(topHex = '#071026', midHex = '#10244d', horHex = '#1e3a6e') {
      return makeCanvas(64, 256, (ctx, w, h) => {
        const g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0.0, topHex);
        g.addColorStop(0.55, midHex);
        g.addColorStop(1.0, horHex);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      });
    },
    softMist() {
      return makeCanvas(256, 256, (ctx, s) => {
        ctx.clearRect(0, 0, s, s);
        for (let i = 0; i < 18; i++) {
          const cx = (0.18 + hash2D(i, 7) * 0.64) * s;
          const cy = (0.18 + hash2D(i, 19) * 0.64) * s;
          const rad = (0.20 + hash2D(i, 31) * 0.24) * s;
          const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
          g.addColorStop(0, 'rgba(215,232,248,0.22)');
          g.addColorStop(1, 'rgba(215,232,248,0)');
          ctx.fillStyle = g;
          ctx.beginPath(); ctx.arc(cx, cy, rad, 0, Math.PI * 2); ctx.fill();
        }
      });
    }
  };

  // =========================================================================
  // 5. WEBGL2 PBR + SUBSURFACE CARTOON + SHADOW MAP SHADERS
  // =========================================================================
  const SHADOW_VS = `#version 300 es
    layout(location = 0) in vec3 aPos;
    uniform mat4 uLightVP;
    uniform mat4 uModel;
    void main() {
      gl_Position = uLightVP * uModel * vec4(aPos, 1.0);
    }`;
  const SHADOW_FS = `#version 300 es
    precision highp float;
    out vec4 outColor;
    void main() { outColor = vec4(1.0); }`;

  const PBR_VS = `#version 300 es
    layout(location = 0) in vec3 aPos;
    layout(location = 1) in vec3 aNorm;
    layout(location = 2) in vec2 aUv;
    uniform mat4 uProj;
    uniform mat4 uView;
    uniform mat4 uModel;
    uniform mat4 uLightVP;
    out vec3 vWorldPos;
    out vec3 vNormal;
    out vec2 vUv;
    out vec4 vShadowPos;
    void main() {
      vec4 wp = uModel * vec4(aPos, 1.0);
      vWorldPos = wp.xyz;
      vNormal = normalize(mat3(uModel) * aNorm);
      vUv = aUv;
      vShadowPos = uLightVP * wp;
      gl_Position = uProj * uView * wp;
    }`;

  const PBR_FS = `#version 300 es
    precision highp float;
    in vec3 vWorldPos;
    in vec3 vNormal;
    in vec2 vUv;
    in vec4 vShadowPos;

    uniform vec3 uCamPos;
    uniform sampler2D uAlbedoTex;
    uniform sampler2D uShadowMap;
    uniform float uUseTex;
    uniform vec3 uColor;
    uniform float uRoughness;
    uniform float uMetallic;
    uniform vec3 uEmissive;
    uniform float uSubsurface;
    uniform vec3 uRimColor;
    uniform float uRimStrength;

    uniform vec3 uSunDir;
    uniform vec3 uSunColor;
    uniform vec3 uSkyColor;
    uniform vec3 uGroundColor;
    uniform vec3 uFogColor;
    uniform float uFogDensity;

    uniform vec3 uLightPos[4];
    uniform vec3 uLightCol[4];

    out vec4 outColor;

    float calcShadow(vec4 sp, vec3 N, vec3 L) {
      vec3 proj = sp.xyz / max(sp.w, 0.0001);
      proj = proj * 0.5 + 0.5;
      if (proj.x < 0.01 || proj.x > 0.99 || proj.y < 0.01 || proj.y > 0.99 || proj.z > 0.99) return 1.0;
      float bias = max(0.0025 * (1.0 - dot(N, L)), 0.0008);
      float texel = 1.0 / 1024.0;
      float sh = 0.0;
      for (int dx = -1; dx <= 1; dx++) {
        for (int dy = -1; dy <= 1; dy++) {
          float d = texture(uShadowMap, proj.xy + vec2(dx, dy) * texel).r;
          sh += (proj.z - bias > d) ? 0.32 : 1.0;
        }
      }
      return sh / 9.0;
    }

    float D_GGX(float NdotH, float r) {
      float a = r * r;
      float a2 = a * a;
      float d = (NdotH * NdotH) * (a2 - 1.0) + 1.0;
      return a2 / max(3.14159265 * d * d, 0.0001);
    }
    float G_Schlick(float NdotV, float r) {
      float k = ((r + 1.0) * (r + 1.0)) * 0.125;
      return NdotV / max(NdotV * (1.0 - k) + k, 0.0001);
    }
    vec3 F_Schlick(float cosT, vec3 F0) {
      return F0 + (1.0 - F0) * pow(clamp(1.0 - cosT, 0.0, 1.0), 5.0);
    }

    vec3 evalLight(vec3 L, vec3 rad, vec3 N, vec3 V, vec3 albedo, vec3 F0, float r, float met, float sss) {
      vec3 H = normalize(V + L);
      float rawDot = dot(N, L);
      float NdotL = max(rawDot, 0.0);
      float NdotV = max(dot(N, V), 0.001);
      float NdotH = max(dot(N, H), 0.0);
      // Warm cartoon subsurface wrap diffuse for skin & soft materials
      float wrapDiff = max((rawDot + sss) / (1.0 + sss), 0.0);
      float D = D_GGX(NdotH, r);
      float G = G_Schlick(NdotV, r) * G_Schlick(max(NdotL, 0.001), r);
      vec3 F = F_Schlick(max(dot(H, V), 0.0), F0);
      vec3 spec = (D * G * F) / max(4.0 * NdotV * max(NdotL, 0.001), 0.001);
      vec3 kD = (1.0 - F) * (1.0 - met);
      return (kD * albedo / 3.14159265) * wrapDiff * rad + spec * NdotL * rad;
    }

    void main() {
      vec3 texCol = mix(vec3(1.0), texture(uAlbedoTex, vUv).rgb, uUseTex);
      vec3 albedo = pow(clamp(uColor * texCol, 0.0, 1.0), vec3(2.2));
      vec3 N = normalize(vNormal);
      vec3 V = normalize(uCamPos - vWorldPos);
      float r = clamp(uRoughness, 0.08, 0.98);
      vec3 F0 = mix(vec3(0.04), albedo, uMetallic);

      // Key sunlight + shadow
      vec3 sunL = normalize(uSunDir);
      float shadow = calcShadow(vShadowPos, N, sunL);
      vec3 Lo = evalLight(sunL, uSunColor * shadow, N, V, albedo, F0, r, uMetallic, uSubsurface);

      // 4 Practical point lights (platform lamps, train windows, lanterns)
      for (int i = 0; i < 4; i++) {
        vec3 toL = uLightPos[i] - vWorldPos;
        float dist = length(toL);
        if (dist < 18.0) {
          float atten = 1.0 / (1.0 + 0.22 * dist + 0.09 * dist * dist);
          Lo += evalLight(toL / max(dist, 0.001), uLightCol[i] * atten, N, V, albedo, F0, r, uMetallic, uSubsurface);
        }
      }

      // Hemisphere sky/ground ambient bounce
      float hemi = N.y * 0.5 + 0.5;
      vec3 amb = mix(uGroundColor, uSkyColor, hemi) * albedo * 0.72;
      // Cartoon rim separation
      float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);
      vec3 rim = uRimColor * fresnel * uRimStrength;

      vec3 col = amb + Lo + rim + pow(max(uEmissive, vec3(0.0)), vec3(2.2));

      // Distance atmospheric fog
      float distCam = length(uCamPos - vWorldPos);
      float fogF = 1.0 - exp(-distCam * uFogDensity);
      col = mix(col, pow(uFogColor, vec3(2.2)), clamp(fogF, 0.0, 0.85));

      // ACES Filmic tone map + gamma
      col = (col * (2.51 * col + 0.03)) / (col * (2.43 * col + 0.59) + 0.14);
      col = pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2));
      outColor = vec4(col, 1.0);
    }`;

  const FX_VS = `#version 300 es
    layout(location = 0) in vec3 aPos;
    layout(location = 2) in vec2 aUv;
    uniform mat4 uProj;
    uniform mat4 uView;
    uniform mat4 uModel;
    out vec2 vUv;
    void main() {
      vUv = aUv;
      gl_Position = uProj * uView * uModel * vec4(aPos, 1.0);
    }`;

  const FX_FS = `#version 300 es
    precision highp float;
    in vec2 vUv;
    uniform sampler2D uTex;
    uniform float uMode; // 0=textured mist/steam, 1=radial glow halo, 2=rain streak, 3=teardrop/sweat
    uniform vec4 uTint;
    uniform vec2 uScroll;
    out vec4 outColor;
    void main() {
      if (uMode < 0.5) {
        vec2 uv = fract(vUv + uScroll);
        vec4 t = texture(uTex, uv);
        float edge = smoothstep(0.0, 0.25, vUv.x) * smoothstep(1.0, 0.75, vUv.x) *
                     smoothstep(0.0, 0.25, vUv.y) * smoothstep(1.0, 0.75, vUv.y);
        outColor = vec4(uTint.rgb * t.rgb, t.a * uTint.a * edge);
      } else if (uMode < 1.5) {
        float d = length(vUv - vec2(0.5));
        float g = smoothstep(0.5, 0.0, d);
        outColor = vec4(uTint.rgb, uTint.a * g * g);
      } else if (uMode < 2.5) {
        float ax = smoothstep(0.5, 0.0, abs(vUv.x - 0.5));
        float ay = smoothstep(0.0, 0.2, vUv.y) * smoothstep(1.0, 0.8, vUv.y);
        outColor = vec4(uTint.rgb, uTint.a * ax * ay);
      } else {
        vec2 p = (vUv - vec2(0.5)) * 2.0;
        float d = length(p);
        float a = smoothstep(1.0, 0.7, d);
        float hi = smoothstep(0.4, 0.0, length(p - vec2(-0.3, -0.3)));
        outColor = vec4(mix(uTint.rgb, vec3(1.0), hi * 0.7), uTint.a * a);
      }
    }`;

  // =========================================================================
  // 6. CORE WEBGL2 RENDERER CLASS (REUSABLE ACROSS SCENES & EXPORTS)
  // =========================================================================
  class Cartoon3DRenderer {
    constructor() {
      this.canvas = document.createElement('canvas');
      this.canvas.width = 720;
      this.canvas.height = 1280;
      this.gl = this.canvas.getContext('webgl2', {
        alpha: false,
        antialias: true,
        depth: true,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance'
      });
      this.isReady = false;
      this.meshes = {};
      this.textures = {};
      this.dynamicTextures = {};
      this.rainSeeds = [];
      this.maxTexSize = 2048;
      if (this.gl) {
        try { this._initGL(); } catch (e) { console.warn('[Cartoon3D] WebGL2 init failed:', e); this.isReady = false; }
      }
    }

    _compileShader(type, src) {
      const gl = this.gl;
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        throw new Error(gl.getShaderInfoLog(sh) || 'Shader error');
      }
      return sh;
    }

    _linkProgram(vsSrc, fsSrc) {
      const gl = this.gl;
      const p = gl.createProgram();
      gl.attachShader(p, this._compileShader(gl.VERTEX_SHADER, vsSrc));
      gl.attachShader(p, this._compileShader(gl.FRAGMENT_SHADER, fsSrc));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(p) || 'Link error');
      }
      return p;
    }

    uploadMesh(geo) {
      const gl = this.gl;
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const bindBuf = (loc, data, size) => {
        const b = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      };
      bindBuf(0, geo.positions, 3);
      bindBuf(1, geo.normals, 3);
      bindBuf(2, geo.uvs, 2);
      const ib = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geo.indices, gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      return { vao, count: geo.indices.length, idxType: gl.UNSIGNED_SHORT };
    }

    uploadTexture(canvasEl, clamp = false) {
      const gl = this.gl;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvasEl);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      const wrap = clamp ? gl.CLAMP_TO_EDGE : gl.REPEAT;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
      return tex;
    }

    getDynamicTexture(key, builderFn, clamp = true) {
      if (!this.gl) return null;
      if (!this.dynamicTextures[key]) {
        this.dynamicTextures[key] = this.uploadTexture(builderFn(), clamp);
      }
      return this.dynamicTextures[key];
    }

    _initGL() {
      const gl = this.gl;
      this.maxTexSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 2048;

      this.shadowProg = this._linkProgram(SHADOW_VS, SHADOW_FS);
      this.shadowU = {
        uLightVP: gl.getUniformLocation(this.shadowProg, 'uLightVP'),
        uModel: gl.getUniformLocation(this.shadowProg, 'uModel')
      };

      this.pbrProg = this._linkProgram(PBR_VS, PBR_FS);
      this.pbrU = {};
      ['uProj', 'uView', 'uModel', 'uLightVP', 'uCamPos', 'uAlbedoTex', 'uShadowMap',
       'uUseTex', 'uColor', 'uRoughness', 'uMetallic', 'uEmissive', 'uSubsurface',
       'uRimColor', 'uRimStrength', 'uSunDir', 'uSunColor', 'uSkyColor', 'uGroundColor',
       'uFogColor', 'uFogDensity'].forEach(n => { this.pbrU[n] = gl.getUniformLocation(this.pbrProg, n); });
      this.pbrU.uLightPos = [0, 1, 2, 3].map(i => gl.getUniformLocation(this.pbrProg, `uLightPos[${i}]`));
      this.pbrU.uLightCol = [0, 1, 2, 3].map(i => gl.getUniformLocation(this.pbrProg, `uLightCol[${i}]`));

      this.fxProg = this._linkProgram(FX_VS, FX_FS);
      this.fxU = {
        uProj: gl.getUniformLocation(this.fxProg, 'uProj'),
        uView: gl.getUniformLocation(this.fxProg, 'uView'),
        uModel: gl.getUniformLocation(this.fxProg, 'uModel'),
        uTex: gl.getUniformLocation(this.fxProg, 'uTex'),
        uMode: gl.getUniformLocation(this.fxProg, 'uMode'),
        uTint: gl.getUniformLocation(this.fxProg, 'uTint'),
        uScroll: gl.getUniformLocation(this.fxProg, 'uScroll')
      };

      // Shadow Map FBO (1024x1024 depth texture)
      this.shadowSize = 1024;
      this.shadowDepthTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.shadowDepthTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT24, this.shadowSize, this.shadowSize, 0, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.shadowFBO = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFBO);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowDepthTex, 0);
      gl.drawBuffers([gl.NONE]);
      gl.readBuffer(gl.NONE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      // Shared Core Meshes (cached once!)
      this.meshes = {
        box: this.uploadMesh(MeshBuilder.createBox(1, 1, 1, 1, 1)),
        plane: this.uploadMesh(MeshBuilder.createPlane(1, 1, 1, 1)),
        planeTiled: this.uploadMesh(MeshBuilder.createPlane(1, 1, 8, 12)),
        sphere: this.uploadMesh(MeshBuilder.createSphere(18, 24, 0.5, 0.5, 0.5)),
        sphereLo: this.uploadMesh(MeshBuilder.createSphere(10, 14, 0.5, 0.5, 0.5)),
        headChubby: this.uploadMesh(MeshBuilder.createSculptedHead(0.28, 0.27, 0.27, 1.1)),
        headSlim: this.uploadMesh(MeshBuilder.createSculptedHead(0.25, 0.27, 0.25, 0.4)),
        hairCap: this.uploadMesh(MeshBuilder.createCartoonHairCap(0.295, 0.285, 0.285)),
        capsuleTorso: this.uploadMesh(MeshBuilder.createCapsule(0.18, 0.19, 0.34, 16, true)),
        capsuleLimb: this.uploadMesh(MeshBuilder.createCapsule(0.068, 0.056, 0.26, 12, false)),
        capsuleLeg: this.uploadMesh(MeshBuilder.createCapsule(0.075, 0.060, 0.28, 12, false)),
        cylinder: this.uploadMesh(MeshBuilder.createCylinder(0.5, 0.5, 1.0, 18, true)),
        torus: this.uploadMesh(MeshBuilder.createTorus(0.22, 0.055, 20, 10)),
        kulhadCup: this.uploadMesh(MeshBuilder.createLathe([[0.001, 0], [0.036, 0.005], [0.044, 0.045], [0.054, 0.095], [0.048, 0.10], [0.001, 0.088]], 16)),
        ghagraSkirt: this.uploadMesh(MeshBuilder.createLathe([[0.12, 0.85], [0.16, 0.58], [0.24, 0.26], [0.33, 0.02]], 28, 12, 0.022)),
        cone: this.uploadMesh(MeshBuilder.createCylinder(0.02, 0.5, 1.0, 16, true)),
        quad: this.uploadMesh(MeshBuilder.createQuad()),
        skyDome: this.uploadMesh(MeshBuilder.createSkyDome(12, 20, 38))
      };

      this.textures = {
        white: this.uploadTexture(TextureFactory.solidWhite(), true),
        skyNight: this.uploadTexture(TextureFactory.skyGradient('#060d22', '#0f2147', '#1d3c73'), true),
        skyDay: this.uploadTexture(TextureFactory.skyGradient('#0284c7', '#38bdf8', '#bae6fd'), true),
        skySunset: this.uploadTexture(TextureFactory.skyGradient('#311042', '#b91c1c', '#f59e0b'), true),
        stationTile: this.uploadTexture(TextureFactory.stationPlatformTiles(), false),
        trainS1: this.uploadTexture(TextureFactory.trainCoachLivery('S1'), true),
        trainCoach: this.uploadTexture(TextureFactory.trainCoachLivery('S2'), true),
        signNewDelhi: this.uploadTexture(TextureFactory.stationSignboard('नई दिल्ली', 'NEW DELHI'), true),
        clock2145: this.uploadTexture(TextureFactory.digitalClock('21:45'), true),
        knit: this.uploadTexture(TextureFactory.fabricKnit(), false),
        brick: this.uploadTexture(TextureFactory.brickWall(), false),
        wood: this.uploadTexture(TextureFactory.woodPlanks(), false),
        grass: this.uploadTexture(TextureFactory.grassGround(), false),
        asphalt: this.uploadTexture(TextureFactory.asphaltRoad(), false),
        snackStall: this.uploadTexture(TextureFactory.snackStallFront(), true),
        mist: this.uploadTexture(TextureFactory.softMist(), false)
      };

      for (let i = 0; i < 65; i++) {
        this.rainSeeds.push({
          x: (hash2D(i, 1) - 0.5) * 9.0,
          ySeed: hash2D(i, 2),
          z: (hash2D(i, 3) - 0.5) * 8.0,
          len: 0.26 + hash2D(i, 4) * 0.26,
          speed: 1.5 + hash2D(i, 5) * 0.8
        });
      }

      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      this.isReady = true;
    }

    supports4K() {
      return this.isReady && this.maxTexSize >= 3840;
    }

    _ensureSize(w, h) {
      const tw = Math.max(120, Math.min(this.maxTexSize || 4096, Math.round(w)));
      const th = Math.max(120, Math.min(this.maxTexSize || 4096, Math.round(h)));
      if (this.canvas.width !== tw || this.canvas.height !== th) {
        this.canvas.width = tw;
        this.canvas.height = th;
      }
      return [tw, th];
    }

    /**
     * Render a full 3D frame from a list of drawCommands & fxCommands + lighting + camera.
     */
    renderFrame(targetCanvasOrCtx, opts = {}) {
      const width = opts.width || 720;
      const height = opts.height || 1280;
      if (!this.isReady) {
        this._renderSoftwareFallback(targetCanvasOrCtx, width, height, opts);
        return;
      }

      const [rw, rh] = this._ensureSize(width, height);
      const gl = this.gl;
      const cam = opts.camera || { eye: [0, 1.55, 4.6], target: [0, 0.95, 0], fovDeg: 40 };
      const light = opts.lighting || {};
      const skyHex = light.skyColor || '#132448';
      const skyRgb = Math3D.hexToRgb01(skyHex, [0.08, 0.14, 0.28]);
      const groundRgb = Math3D.hexToRgb01(light.groundColor || '#1e293b', [0.12, 0.16, 0.23]);
      const fogRgb = Math3D.hexToRgb01(light.fogColor || skyHex, skyRgb);
      const sunDir = light.sunDir || [0.45, 0.85, 0.55];
      const sunColor = light.sunColor || [1.35, 1.28, 1.15];
      const fogDensity = light.fogDensity ?? 0.032;

      const drawList = opts.drawList || [];
      const fxList = opts.fxList || [];

      // 1. Shadow Depth Pass
      const sunLen = Math.hypot(sunDir[0], sunDir[1], sunDir[2]) || 1;
      const sd = [sunDir[0] / sunLen, sunDir[1] / sunLen, sunDir[2] / sunLen];
      const focusTarget = cam.shadowFocus || [0, 0.6, 0];
      const lightEye = [focusTarget[0] + sd[0] * 12, focusTarget[1] + sd[1] * 12, focusTarget[2] + sd[2] * 12];
      const lightView = Math3D.mat4LookAt(lightEye, focusTarget, [0, 1, 0]);
      const lightProj = Math3D.mat4Ortho(-7.5, 7.5, -7.5, 7.5, 1.0, 28.0);
      const lightVP = Math3D.mat4Multiply(lightProj, lightView);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFBO);
      gl.viewport(0, 0, this.shadowSize, this.shadowSize);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.FRONT);
      gl.useProgram(this.shadowProg);
      gl.uniformMatrix4fv(this.shadowU.uLightVP, false, lightVP);

      for (let i = 0; i < drawList.length; i++) {
        const cmd = drawList[i];
        if (cmd.castShadow === false) continue;
        const mesh = this.meshes[cmd.mesh];
        if (!mesh) continue;
        gl.uniformMatrix4fv(this.shadowU.uModel, false, cmd.model);
        gl.bindVertexArray(mesh.vao);
        gl.drawElements(gl.TRIANGLES, mesh.count, mesh.idxType, 0);
      }

      gl.cullFace(gl.BACK);
      gl.disable(gl.CULL_FACE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      // 2. Main PBR Color Pass
      gl.viewport(0, 0, rw, rh);
      gl.clearColor(skyRgb[0], skyRgb[1], skyRgb[2], 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      const aspect = rw / Math.max(1, rh);
      const fovRad = ((cam.fovDeg || 40) * Math.PI) / 180;
      const proj = Math3D.mat4Perspective(fovRad, aspect, 0.1, 80.0);
      const view = Math3D.mat4LookAt(cam.eye, cam.target, [0, 1, 0]);

      gl.useProgram(this.pbrProg);
      gl.uniformMatrix4fv(this.pbrU.uProj, false, proj);
      gl.uniformMatrix4fv(this.pbrU.uView, false, view);
      gl.uniformMatrix4fv(this.pbrU.uLightVP, false, lightVP);
      gl.uniform3fv(this.pbrU.uCamPos, cam.eye);
      gl.uniform3fv(this.pbrU.uSunDir, sd);
      gl.uniform3fv(this.pbrU.uSunColor, sunColor);
      gl.uniform3fv(this.pbrU.uSkyColor, skyRgb);
      gl.uniform3fv(this.pbrU.uGroundColor, groundRgb);
      gl.uniform3fv(this.pbrU.uFogColor, fogRgb);
      gl.uniform1f(this.pbrU.uFogDensity, fogDensity);

      const pts = light.pointLights || [];
      for (let i = 0; i < 4; i++) {
        const pl = pts[i];
        gl.uniform3fv(this.pbrU.uLightPos[i], pl ? pl.pos : [0, -50, 0]);
        gl.uniform3fv(this.pbrU.uLightCol[i], pl ? pl.col : [0, 0, 0]);
      }

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.shadowDepthTex);
      gl.uniform1i(this.pbrU.uShadowMap, 1);

      for (let i = 0; i < drawList.length; i++) {
        const cmd = drawList[i];
        const mesh = this.meshes[cmd.mesh];
        if (!mesh) continue;
        const tex = cmd.tex ? (typeof cmd.tex === 'string' ? this.textures[cmd.tex] : cmd.tex) : null;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex || this.textures.white);
        gl.uniform1i(this.pbrU.uAlbedoTex, 0);
        gl.uniform1f(this.pbrU.uUseTex, tex ? 1.0 : 0.0);
        gl.uniformMatrix4fv(this.pbrU.uModel, false, cmd.model);
        gl.uniform3fv(this.pbrU.uColor, cmd.color || [1, 1, 1]);
        gl.uniform1f(this.pbrU.uRoughness, cmd.roughness ?? 0.65);
        gl.uniform1f(this.pbrU.uMetallic, cmd.metallic ?? 0.0);
        gl.uniform3fv(this.pbrU.uEmissive, cmd.emissive || [0, 0, 0]);
        gl.uniform1f(this.pbrU.uSubsurface, cmd.subsurface ?? 0.15);
        gl.uniform3fv(this.pbrU.uRimColor, cmd.rimColor || [0.45, 0.72, 1.0]);
        gl.uniform1f(this.pbrU.uRimStrength, cmd.rimStrength ?? 0.25);

        gl.bindVertexArray(mesh.vao);
        gl.drawElements(gl.TRIANGLES, mesh.count, mesh.idxType, 0);
      }

      // 3. Transparent FX Pass (Glows, Mist, Rain, Steam, Sweat Drops)
      if (fxList.length > 0) {
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        gl.useProgram(this.fxProg);
        gl.uniformMatrix4fv(this.fxU.uProj, false, proj);
        gl.uniformMatrix4fv(this.fxU.uView, false, view);
        gl.bindVertexArray(this.meshes.quad.vao);

        for (let i = 0; i < fxList.length; i++) {
          const fx = fxList[i];
          const tex = fx.tex ? (typeof fx.tex === 'string' ? this.textures[fx.tex] : fx.tex) : this.textures.mist;
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.uniform1i(this.fxU.uTex, 0);
          gl.uniform1f(this.fxU.uMode, fx.mode ?? 1.0);
          gl.uniform4fv(this.fxU.uTint, fx.tint || [1, 1, 1, 0.4]);
          gl.uniform2fv(this.fxU.uScroll, fx.scroll || [0, 0]);
          gl.uniformMatrix4fv(this.fxU.uModel, false, fx.model);
          gl.drawElements(gl.TRIANGLES, this.meshes.quad.count, this.meshes.quad.idxType, 0);
        }
        gl.depthMask(true);
        gl.disable(gl.BLEND);
      }

      // 4. Composite onto caller's 2D canvas
      this._compositeToTarget(targetCanvasOrCtx, rw, rh, opts);
    }

    _compositeToTarget(targetCanvasOrCtx, rw, rh, opts) {
      let ctx = targetCanvasOrCtx;
      if (targetCanvasOrCtx && typeof targetCanvasOrCtx.getContext === 'function') {
        ctx = targetCanvasOrCtx.getContext('2d');
      }
      if (!ctx || typeof ctx.drawImage !== 'function') return;
      const destW = opts.destWidth || (ctx.canvas ? ctx.canvas.width : rw);
      const destH = opts.destHeight || (ctx.canvas ? ctx.canvas.height : rh);
      ctx.drawImage(this.canvas, 0, 0, destW, destH);
    }

    _renderSoftwareFallback(targetCanvasOrCtx, width, height, opts) {
      let ctx = targetCanvasOrCtx;
      if (targetCanvasOrCtx && typeof targetCanvasOrCtx.getContext === 'function') {
        ctx = targetCanvasOrCtx.getContext('2d');
      }
      if (!ctx || typeof ctx.fillRect !== 'function') return;
      const destW = opts.destWidth || (ctx.canvas ? ctx.canvas.width : width);
      const destH = opts.destHeight || (ctx.canvas ? ctx.canvas.height : height);
      const light = opts.lighting || {};
      const g = ctx.createLinearGradient(0, 0, 0, destH);
      g.addColorStop(0, light.skyColor || '#0f172a');
      g.addColorStop(0.58, light.fogColor || '#1e3a8a');
      g.addColorStop(1, light.groundColor || '#334155');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, destW, destH);
      const cam = opts.camera || {};
      const shift = Math.round((((cam.eye && cam.eye[0]) || 0) * 28) % 90);
      ctx.fillStyle = 'rgba(232, 156, 101, 0.92)';
      ctx.beginPath();
      ctx.arc(destW * 0.5 + shift, destH * 0.45, Math.max(18, destW * 0.08), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  let _sharedRenderer = null;
  function getSharedRenderer() {
    if (!_sharedRenderer && typeof document !== 'undefined') {
      _sharedRenderer = new Cartoon3DRenderer();
    }
    return _sharedRenderer;
  }

  return {
    Math3D,
    BoneNode,
    MeshBuilder,
    TextureFactory,
    Cartoon3DRenderer,
    getSharedRenderer
  };
});
