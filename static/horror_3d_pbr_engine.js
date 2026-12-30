/**
 * Modular 3D Stylized Horror Scene Renderer (WebGL2 Cook-Torrance PBR + 2D HUD Overlay)
 * Aesthetic: Semi-realistic Blender / indie 3D CGI matte clay-fabric PBR shaders,
 * balanced cool overcast fill + flickering warm #F8E9A1 doorframe lanterns (zero crushed blacks).
 * Supports smooth 24fps export in 9:16 vertical and 16:9 widescreen formats.
 */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.Horror3DPBR = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // =========================================================================
  // 1. COMPACT 3D MATH MODULE
  // =========================================================================
  const Math3D = {
    mat4Identity() {
      const m = new Float32Array(16);
      m[0] = m[5] = m[10] = m[15] = 1;
      return m;
    },
    mat4Multiply(a, b) {
      const o = new Float32Array(16);
      for (let c = 0; c < 4; c++) {
        for (let r = 0; r < 4; r++) {
          o[c * 4 + r] =
            a[0 * 4 + r] * b[c * 4 + 0] +
            a[1 * 4 + r] * b[c * 4 + 1] +
            a[2 * 4 + r] * b[c * 4 + 2] +
            a[3 * 4 + r] * b[c * 4 + 3];
        }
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
    mat4LookAt(eye, target, up) {
      let zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
      let zLen = Math.hypot(zx, zy, zz) || 1;
      zx /= zLen; zy /= zLen; zz /= zLen;
      let xx = up[1] * zz - up[2] * zy;
      let xy = up[2] * zx - up[0] * zz;
      let xz = up[0] * zy - up[1] * zx;
      let xLen = Math.hypot(xx, xy, xz) || 1;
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
    mat4TRS(pos, rotY, rotX, scale) {
      const cy = Math.cos(rotY || 0), sy = Math.sin(rotY || 0);
      const cx = Math.cos(rotX || 0), sx = Math.sin(rotX || 0);
      const s = Array.isArray(scale) ? scale : [scale || 1, scale || 1, scale || 1];
      const m = new Float32Array(16);
      m[0] = cy * s[0];
      m[1] = sx * sy * s[0];
      m[2] = -cx * sy * s[0];
      m[4] = 0;
      m[5] = cx * s[1];
      m[6] = sx * s[1];
      m[8] = sy * s[2];
      m[9] = -sx * cy * s[2];
      m[10] = cx * cy * s[2];
      m[12] = pos[0] || 0;
      m[13] = pos[1] || 0;
      m[14] = pos[2] || 0;
      m[15] = 1;
      return m;
    },
    clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); },
    smoothstep(e0, e1, x) {
      const u = Math.max(0, Math.min(1, (x - e0) / ((e1 - e0) || 1)));
      return u * u * (3 - 2 * u);
    }
  };

  // =========================================================================
  // 2. PROCEDURAL PBR TEXTURE SYNTHESIZER
  // =========================================================================
  function hash2D(x, y) {
    const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
    return n - Math.floor(n);
  }

  function makeCanvasTex(size, drawFn) {
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');
    drawFn(ctx, size);
    return c;
  }

  const ProceduralTextures = {
    createBrickPlasterTexture() {
      return makeCanvasTex(256, (ctx, s) => {
        ctx.fillStyle = '#6A5147';
        ctx.fillRect(0, 0, s, s);
        const rows = 8, cols = 4;
        const bh = s / rows, bw = s / cols;
        for (let r = 0; r < rows; r++) {
          const offset = (r % 2) * (bw * 0.5);
          for (let c = -1; c <= cols; c++) {
            const x = c * bw + offset;
            const y = r * bh;
            const jitter = (hash2D(c + 5, r + 3) - 0.5) * 20;
            const rv = Math.round(108 + jitter);
            const gv = Math.round(80 + jitter * 0.8);
            const bv = Math.round(69 + jitter * 0.7);
            ctx.fillStyle = `rgb(${rv},${gv},${bv})`;
            ctx.fillRect(x + 2, y + 2, bw - 4, bh - 4);
            // Weathered mortar highlight & dampness patches
            ctx.fillStyle = 'rgba(28, 20, 17, 0.34)';
            ctx.fillRect(x, y, bw, 2.5);
            ctx.fillRect(x, y, 2.5, bh);
          }
        }
        // Subtle dampness plaster streaks + surface grain
        for (let i = 0; i < 650; i++) {
          const px = hash2D(i, 1.3) * s;
          const py = hash2D(i, 7.9) * s;
          const dark = hash2D(i, 13.1) > 0.5;
          ctx.fillStyle = dark ? 'rgba(32, 22, 18, 0.14)' : 'rgba(165, 138, 122, 0.08)';
          ctx.fillRect(px, py, 2 + hash2D(i, 3.1) * 5, 2 + hash2D(i, 9.2) * 14);
        }
      });
    },

    createSlateWainscotTexture() {
      return makeCanvasTex(256, (ctx, s) => {
        const g = ctx.createLinearGradient(0, 0, 0, s);
        g.addColorStop(0, '#445C66');
        g.addColorStop(0.55, '#354952');
        g.addColorStop(1, '#233138');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, s, s);
        for (let i = 0; i < 700; i++) {
          const px = hash2D(i, 2.1) * s;
          const py = hash2D(i, 8.7) * s;
          ctx.fillStyle = (i % 2 === 0) ? 'rgba(15, 23, 28, 0.15)' : 'rgba(120, 148, 158, 0.08)';
          ctx.fillRect(px, py, 3, 4 + hash2D(i, 4.4) * 10);
        }
      });
    },

    createCobaltWoodTexture() {
      return makeCanvasTex(256, (ctx, s) => {
        ctx.fillStyle = '#144A8E';
        ctx.fillRect(0, 0, s, s);
        const planks = 4;
        const pw = s / planks;
        for (let i = 0; i < planks; i++) {
          const px = i * pw;
          const g = ctx.createLinearGradient(px, 0, px + pw, 0);
          g.addColorStop(0, '#0D356A');
          g.addColorStop(0.14, '#17529C');
          g.addColorStop(0.86, '#144A8E');
          g.addColorStop(1, '#09264E');
          ctx.fillStyle = g;
          ctx.fillRect(px, 0, pw, s);
          ctx.fillStyle = '#071B36';
          ctx.fillRect(px, 0, 3, s);
        }
        for (let i = 0; i < 240; i++) {
          const px = hash2D(i, 5.2) * s;
          const py = hash2D(i, 11.4) * s;
          ctx.fillStyle = 'rgba(7, 25, 58, 0.22)';
          ctx.fillRect(px, py, 2, 18 + hash2D(i, 2.2) * 32);
        }
      });
    },

    createRibbonStripeTexture(baseHex, stripeHex) {
      return makeCanvasTex(128, (ctx, s) => {
        ctx.fillStyle = baseHex || '#274680';
        ctx.fillRect(0, 0, s, s);
        // Vertical flute shading
        for (let x = 0; x < s; x += 16) {
          ctx.fillStyle = 'rgba(0,0,0,0.16)';
          ctx.fillRect(x, 0, 6, s);
          ctx.fillStyle = 'rgba(255,255,255,0.06)';
          ctx.fillRect(x + 7, 0, 4, s);
        }
        // Light striped ends at bottom of UV band (v > 0.72)
        ctx.fillStyle = stripeHex || '#CBD5E1';
        ctx.fillRect(0, s * 0.78, s, s * 0.06);
        ctx.fillRect(0, s * 0.87, s, s * 0.05);
        ctx.fillRect(0, s * 0.94, s, s * 0.04);
      });
    },

    createMistNoiseTexture() {
      return makeCanvasTex(256, (ctx, s) => {
        ctx.clearRect(0, 0, s, s);
        for (let i = 0; i < 28; i++) {
          const cx = hash2D(i, 4.1) * s;
          const cy = hash2D(i, 9.7) * s;
          const r = 34 + hash2D(i, 2.9) * 58;
          const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, r);
          g.addColorStop(0, 'rgba(176, 198, 224, 0.24)');
          g.addColorStop(1, 'rgba(110, 134, 164, 0)');
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.fill();
        }
      });
    }
  };

  // =========================================================================
  // 3. PROCEDURAL 3D MESH BUILDER (INDEXED TRIANGLES WITH NORMALS + AO)
  // =========================================================================
  const MeshBuilder = {
    createBuffer() {
      return { pos: [], norm: [], uv: [], ao: [], idx: [] };
    },

    addBox(buf, cx, cy, cz, sx, sy, sz, aoVal = 1.0, uvScale = [1, 1]) {
      const hx = sx * 0.5, hy = sy * 0.5, hz = sz * 0.5;
      const faces = [
        { n: [0, 0, 1],  v: [[-hx,-hy,hz],[hx,-hy,hz],[hx,hy,hz],[-hx,hy,hz]] },
        { n: [0, 0, -1], v: [[hx,-hy,-hz],[-hx,-hy,-hz],[-hx,hy,-hz],[hx,hy,-hz]] },
        { n: [1, 0, 0],  v: [[hx,-hy,hz],[hx,-hy,-hz],[hx,hy,-hz],[hx,hy,hz]] },
        { n: [-1, 0, 0], v: [[-hx,-hy,-hz],[-hx,-hy,hz],[-hx,hy,hz],[-hx,hy,-hz]] },
        { n: [0, 1, 0],  v: [[-hx,hy,hz],[hx,hy,hz],[hx,hy,-hz],[-hx,hy,-hz]] },
        { n: [0, -1, 0], v: [[-hx,-hy,-hz],[hx,-hy,-hz],[hx,-hy,hz],[-hx,-hy,hz]] }
      ];
      const uvs = [[0, 0], [uvScale[0], 0], [uvScale[0], uvScale[1]], [0, uvScale[1]]];
      faces.forEach(f => {
        const base = buf.pos.length / 3;
        f.v.forEach((p, k) => {
          buf.pos.push(cx + p[0], cy + p[1], cz + p[2]);
          buf.norm.push(f.n[0], f.n[1], f.n[2]);
          buf.uv.push(uvs[k][0], uvs[k][1]);
          buf.ao.push(k < 2 ? aoVal * 0.88 : aoVal);
        });
        buf.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      });
    },

    addSphere(buf, cx, cy, cz, rx, ry, rz, segU = 16, segV = 12, aoFn = null) {
      const start = buf.pos.length / 3;
      for (let iv = 0; iv <= segV; iv++) {
        const v = iv / segV;
        const phi = v * Math.PI;
        const sp = Math.sin(phi), cp = Math.cos(phi);
        for (let iu = 0; iu <= segU; iu++) {
          const u = iu / segU;
          const theta = u * Math.PI * 2;
          const ct = Math.cos(theta), st = Math.sin(theta);
          const nx = sp * ct, ny = cp, nz = sp * st;
          const px = cx + nx * rx, py = cy + ny * ry, pz = cz + nz * rz;
          const invLen = Math.hypot(nx / (rx || 1), ny / (ry || 1), nz / (rz || 1)) || 1;
          buf.pos.push(px, py, pz);
          buf.norm.push((nx / (rx || 1)) / invLen, (ny / (ry || 1)) / invLen, (nz / (rz || 1)) / invLen);
          buf.uv.push(u, v);
          buf.ao.push(aoFn ? aoFn(nx, ny, nz, u, v) : 1.0);
        }
      }
      const stride = segU + 1;
      for (let iv = 0; iv < segV; iv++) {
        for (let iu = 0; iu < segU; iu++) {
          const a = start + iv * stride + iu;
          const b = a + stride;
          buf.idx.push(a, b, a + 1, a + 1, b, b + 1);
        }
      }
    },

    addTorus(buf, cx, cy, cz, majorR, minorR, segU = 22, segV = 10, tiltX = 0, aoBase = 0.9) {
      const start = buf.pos.length / 3;
      const ctx = Math.cos(tiltX), stx = Math.sin(tiltX);
      for (let iu = 0; iu <= segU; iu++) {
        const u = iu / segU;
        const th = u * Math.PI * 2;
        const cth = Math.cos(th), sth = Math.sin(th);
        for (let iv = 0; iv <= segV; iv++) {
          const v = iv / segV;
          const ph = v * Math.PI * 2;
          const cph = Math.cos(ph), sph = Math.sin(ph);
          const rr = majorR + minorR * cph;
          const lx = rr * cth;
          const ly = minorR * sph;
          const lz = rr * sth;
          const ry = ly * ctx - lz * stx;
          const rz = ly * stx + lz * ctx;
          let nx = cph * cth, ny = sph, nz = cph * sth;
          const nry = ny * ctx - nz * stx;
          const nrz = ny * stx + nz * ctx;
          buf.pos.push(cx + lx, cy + ry, cz + rz);
          buf.norm.push(nx, nry, nrz);
          buf.uv.push(u, v);
          buf.ao.push(aoBase + 0.1 * Math.max(0, sph));
        }
      }
      const stride = segV + 1;
      for (let iu = 0; iu < segU; iu++) {
        for (let iv = 0; iv < segV; iv++) {
          const a = start + iu * stride + iv;
          const b = a + stride;
          buf.idx.push(a, b, a + 1, a + 1, b, b + 1);
        }
      }
    },

    /**
     * Build a fluted / vertically pleated bell gown + bodice mesh (true 3D flutes).
     */
    addFlutedGown(buf, baseY = 0) {
      const rings = 22, segs = 40, flutes = 11;
      const start = buf.pos.length / 3;
      const pts = [];
      for (let ir = 0; ir <= rings; ir++) {
        const t = ir / rings; // 0 = hem, 1 = shoulder base
        const y = baseY + t * 1.38;
        let baseR;
        if (t < 0.62) {
          // Bell-shaped pleated skirt tapering toward waist
          const u = t / 0.62;
          baseR = 0.34 - 0.15 * Math.pow(u, 0.78);
        } else {
          // Sculpted bust & shoulder flare then neck gather
          const u = (t - 0.62) / 0.38;
          baseR = 0.19 + Math.sin(u * Math.PI * 0.85) * 0.08 - u * 0.04;
        }
        const fluteDepth = t < 0.68 ? (0.036 * (1 - t * 0.5)) : (0.015 * (1 - (t - 0.68) / 0.32));
        for (let is = 0; is <= segs; is++) {
          const ang = (is / segs) * Math.PI * 2;
          const fluteWave = Math.cos(ang * flutes);
          const r = baseR + fluteDepth * fluteWave;
          const scaleZ = 0.82;
          const px = Math.cos(ang) * r;
          const pz = Math.sin(ang) * r * scaleZ;
          pts.push({
            p: [px, y, pz],
            ao: 0.74 + 0.26 * (0.5 + 0.5 * fluteWave) * (0.4 + 0.6 * t),
            uv: [is / segs, 1 - t]
          });
        }
      }
      const stride = segs + 1;
      // Smooth approximate radial + vertical normals per ring vertex
      for (let ir = 0; ir <= rings; ir++) {
        for (let is = 0; is <= segs; is++) {
          const idx = ir * stride + is;
          const pt = pts[idx];
          const prevS = pts[ir * stride + ((is - 1 + segs) % segs)].p;
          const nextS = pts[ir * stride + ((is + 1) % segs)].p;
          const prevR = pts[Math.max(0, ir - 1) * stride + is].p;
          const nextR = pts[Math.min(rings, ir + 1) * stride + is].p;
          const tx = nextS[0] - prevS[0], ty = nextS[1] - prevS[1], tz = nextS[2] - prevS[2];
          const bx = nextR[0] - prevR[0], by = nextR[1] - prevR[1], bz = nextR[2] - prevR[2];
          let nx = ty * bz - tz * by;
          let ny = tz * bx - tx * bz;
          let nz = tx * by - ty * bx;
          const len = Math.hypot(nx, ny, nz) || 1;
          buf.pos.push(pt.p[0], pt.p[1], pt.p[2]);
          buf.norm.push(nx / len, ny / len, nz / len);
          buf.uv.push(pt.uv[0], pt.uv[1]);
          buf.ao.push(pt.ao);
        }
      }
      for (let ir = 0; ir < rings; ir++) {
        for (let is = 0; is < segs; is++) {
          const a = start + ir * stride + is;
          const b = a + stride;
          buf.idx.push(a, a + 1, b, a + 1, b + 1, b);
        }
      }
    },

    /**
     * Sculpted stylized 3D clay head with cheekbones, jaw taper, brow ridge & eye sockets.
     */
    addSculptedHead(buf, cy = 1.66) {
      const segU = 28, segV = 22;
      const start = buf.pos.length / 3;
      const grid = [];
      for (let iv = 0; iv <= segV; iv++) {
        const v = iv / segV;
        const phi = v * Math.PI;
        const sp = Math.sin(phi), cp = Math.cos(phi);
        for (let iu = 0; iu <= segU; iu++) {
          const u = iu / segU;
          const th = u * Math.PI * 2;
          const st = Math.sin(th), ct = Math.cos(th); // face looks toward +Z (st > 0)
          let rx = 0.128, ry = 0.162, rz = 0.138;
          let px = sp * ct * rx;
          let py = cp * ry;
          let pz = sp * st * rz;
          let ao = 0.96;

          if (st > 0.15) {
            // Taper jaw smoothly below mouth
            if (cp < -0.15) {
              const jawT = Math.min(1, (-cp - 0.15) / 0.75);
              px *= (1 - 0.28 * jawT);
              pz *= (1 - 0.12 * jawT);
            }
            // Cheekbones bulge gently
            const cheek = Math.exp(-Math.pow((cp + 0.06) / 0.22, 2)) * Math.exp(-Math.pow((Math.abs(ct) - 0.42) / 0.25, 2));
            pz += cheek * 0.015;
            // Subtle nose bridge + tip protrusion centered at x=0
            const noseW = Math.exp(-Math.pow(ct / 0.16, 2));
            const noseH = Math.exp(-Math.pow((cp + 0.02) / 0.22, 2));
            pz += noseW * noseH * 0.036;
            // Subtle brow ridge tension + recessed orbital eye sockets
            const brow = Math.exp(-Math.pow((cp - 0.24) / 0.10, 2)) * (0.6 + 0.4 * Math.exp(-Math.pow(ct / 0.5, 2)));
            pz += brow * 0.018;
            const socketL = Math.exp(-Math.pow((ct + 0.34) / 0.18, 2)) * Math.exp(-Math.pow((cp - 0.11) / 0.12, 2));
            const socketR = Math.exp(-Math.pow((ct - 0.34) / 0.18, 2)) * Math.exp(-Math.pow((cp - 0.11) / 0.12, 2));
            const socket = Math.max(socketL, socketR);
            pz -= socket * 0.022;
            ao -= socket * 0.22;
            // Subtle mouth crease below nose
            const lip = Math.exp(-Math.pow((cp + 0.36) / 0.06, 2)) * Math.exp(-Math.pow(ct / 0.22, 2));
            pz -= lip * 0.008;
            ao -= lip * 0.12;
          }
          grid.push({ p: [px, cy + py, pz], ao, uv: [u, v] });
        }
      }
      const stride = segU + 1;
      for (let iv = 0; iv <= segV; iv++) {
        for (let iu = 0; iu <= segU; iu++) {
          const cur = grid[iv * stride + iu];
          const pU0 = grid[iv * stride + ((iu - 1 + segU) % segU)].p;
          const pU1 = grid[iv * stride + ((iu + 1) % segU)].p;
          const pV0 = grid[Math.max(0, iv - 1) * stride + iu].p;
          const pV1 = grid[Math.min(segV, iv + 1) * stride + iu].p;
          const tx = pU1[0] - pU0[0], ty = pU1[1] - pU0[1], tz = pU1[2] - pU0[2];
          const bx = pV1[0] - pV0[0], by = pV1[1] - pV0[1], bz = pV1[2] - pV0[2];
          let nx = by * tz - bz * ty;
          let ny = bz * tx - bx * tz;
          let nz = bx * ty - by * tx;
          const len = Math.hypot(nx, ny, nz) || 1;
          buf.pos.push(cur.p[0], cur.p[1], cur.p[2]);
          buf.norm.push(nx / len, ny / len, nz / len);
          buf.uv.push(cur.uv[0], cur.uv[1]);
          buf.ao.push(cur.ao);
        }
      }
      for (let iv = 0; iv < segV; iv++) {
        for (let iu = 0; iu < segU; iu++) {
          const a = start + iv * stride + iu;
          const b = a + stride;
          buf.idx.push(a, a + 1, b, a + 1, b + 1, b);
        }
      }
    },

    /**
     * Draped curved shoulder ribbon panel (left or right) falling cleanly down front torso.
     */
    addDrapedRibbon(buf, side = -1) {
      const start = buf.pos.length / 3;
      const steps = 14, width = 0.095;
      for (let i = 0; i <= steps; i++) {
        const v = i / steps; // 0 = head crown top, 1 = striped end below chest
        const y = 1.84 - v * 0.92;
        const xMid = side * (0.14 + Math.sin(v * Math.PI * 0.65) * 0.14);
        const zMid = -0.02 + Math.sin(v * Math.PI * 0.52) * 0.24 + v * 0.02;
        const nx = side * 0.22, ny = 0.15, nz = 0.96;
        const nl = Math.hypot(nx, ny, nz);
        for (let s = 0; s <= 1; s++) {
          const wOff = (s - 0.5) * width;
          buf.pos.push(xMid + wOff, y, zMid + (s === 0 ? 0.008 : -0.004));
          buf.norm.push(nx / nl, ny / nl, nz / nl);
          buf.uv.push(s, v);
          buf.ao.push(0.84 + 0.14 * v);
        }
      }
      for (let i = 0; i < steps; i++) {
        const a = start + i * 2;
        buf.idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    },

    /**
     * Stiff hanging arm sleeve mesh (angled slightly down + hand sphere + wrist cuff rings added separately).
     */
    addSleeveAndArm(buf, side = -1) {
      const sx = side * 0.23, sy = 1.32, sz = 0.0;
      const ex = side * 0.31, ey = 0.98, ez = 0.03;
      const hx = side * 0.32, hy = 0.69, hz = 0.08;
      const rings = 10, segs = 14;
      const start = buf.pos.length / 3;
      for (let i = 0; i <= rings; i++) {
        const t = i / rings;
        const u = t < 0.5 ? t * 2 : (t - 0.5) * 2;
        const px = t < 0.5 ? sx + (ex - sx) * u : ex + (hx - ex) * u;
        const py = t < 0.5 ? sy + (ey - sy) * u : ey + (hy - ey) * u;
        const pz = t < 0.5 ? sz + (ez - sz) * u : ez + (hz - ez) * u;
        const rad = 0.068 - t * 0.022;
        for (let s = 0; s <= segs; s++) {
          const ang = (s / segs) * Math.PI * 2;
          const ca = Math.cos(ang), sa = Math.sin(ang);
          buf.pos.push(px + ca * rad, py, pz + sa * rad);
          buf.norm.push(ca, 0.1, sa);
          buf.uv.push(s / segs, t);
          buf.ao.push(0.8 + 0.18 * (1 - t));
        }
      }
      const stride = segs + 1;
      for (let i = 0; i < rings; i++) {
        for (let s = 0; s < segs; s++) {
          const a = start + i * stride + s;
          const b = a + stride;
          buf.idx.push(a, a + 1, b, a + 1, b + 1, b);
        }
      }
      return { handX: hx, handY: hy - 0.05, handZ: hz + 0.01 };
    }
  };

  // =========================================================================
  // 4. WEBGL2 COOK-TORRANCE PBR SHADERS + VOLUMETRIC MIST/RAIN + HUD
  // =========================================================================
  const PBR_VERT = `#version 300 es
  precision highp float;
  layout(location=0) in vec3 aPos;
  layout(location=1) in vec3 aNorm;
  layout(location=2) in vec2 aUv;
  layout(location=3) in float aAo;

  uniform mat4 uProj;
  uniform mat4 uView;
  uniform mat4 uModel;

  out vec3 vWorldPos;
  out vec3 vWorldNorm;
  out vec2 vUv;
  out float vAo;

  void main() {
    vec4 wp = uModel * vec4(aPos, 1.0);
    vWorldPos = wp.xyz;
    vWorldNorm = normalize(mat3(uModel) * aNorm);
    vUv = aUv;
    vAo = aAo;
    gl_Position = uProj * uView * wp;
  }`;

  const PBR_FRAG = `#version 300 es
  precision highp float;
  in vec3 vWorldPos;
  in vec3 vWorldNorm;
  in vec2 vUv;
  in float vAo;

  uniform vec3 uCamPos;
  uniform vec3 uBaseColor;
  uniform float uRoughness;
  uniform float uMetallic;
  uniform float uSubsurface;
  uniform float uEmissive;
  uniform float uBumpStrength;
  uniform float uUseTex;
  uniform sampler2D uTex;
  uniform float uFlickerL;
  uniform float uFlickerR;
  uniform float uDoorShadow;
  uniform float uTime;

  out vec4 outColor;

  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  float ggxD(float ndoth, float rough) {
    float a = rough * rough;
    float a2 = a * a;
    float d = ndoth * ndoth * (a2 - 1.0) + 1.0;
    return a2 / (3.14159265 * d * d + 0.0001);
  }

  float schlickG1(float ndotv, float rough) {
    float r = rough + 1.0;
    float k = (r * r) * 0.125;
    return ndotv / (ndotv * (1.0 - k) + k + 0.0001);
  }

  void main() {
    vec3 albedo = uBaseColor;
    vec3 N = normalize(vWorldNorm);
    if (uUseTex > 0.5) {
      vec3 texCol = texture(uTex, vUv).rgb;
      albedo *= texCol;
      if (uBumpStrength > 0.001) {
        vec2 e = vec2(1.0 / 256.0, 0.0);
        float c0 = dot(texCol, vec3(0.3, 0.59, 0.11));
        float cx = dot(texture(uTex, vUv + e.xy).rgb, vec3(0.3, 0.59, 0.11));
        float cy = dot(texture(uTex, vUv + e.yx).rgb, vec3(0.3, 0.59, 0.11));
        vec3 upRef = abs(N.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
        vec3 T = normalize(cross(upRef, N));
        vec3 B = cross(N, T);
        N = normalize(N + (T * (c0 - cx) + B * (c0 - cy)) * uBumpStrength);
      }
    }

    vec3 V = normalize(uCamPos - vWorldPos);
    float rough = clamp(uRoughness, 0.08, 0.98);
    vec3 F0 = mix(vec3(0.04), albedo, uMetallic);

    // Balanced cool overcast night hemisphere + doorway rim fill (never crushed pitch black!)
    vec3 skyFill = vec3(0.28, 0.36, 0.48);
    vec3 gndFill = vec3(0.11, 0.15, 0.20);
    float hemi = N.y * 0.5 + 0.5;
    vec3 ambient = mix(gndFill, skyFill, hemi) * albedo * (0.62 * vAo + 0.25);

    // Soft overcast directional moon/sky key + cool doorway backlight rim
    vec3 totalLight = ambient;

    vec3 L_sky = normalize(vec3(-0.22, 0.86, 0.46));
    float ndlSky = max(dot(N, L_sky), 0.0);
    float wrapSky = max((dot(N, L_sky) + uSubsurface * 0.45) / (1.0 + uSubsurface * 0.45), 0.0);
    totalLight += albedo * vec3(0.42, 0.52, 0.68) * wrapSky * 0.68 * vAo;

    // Two boxy doorframe lantern point lights (#F8E9A1) + doorway mist backlight
    vec3 lanternLPos = vec3(-0.98, 2.15, -0.58);
    vec3 lanternRPos = vec3( 0.98, 2.15, -0.58);
    vec3 doorMistPos = vec3( 0.00, 1.45, -1.10);

    vec3 lPositions[3];
    lPositions[0] = lanternLPos;
    lPositions[1] = lanternRPos;
    lPositions[2] = doorMistPos;

    vec3 lColors[3];
    lColors[0] = vec3(1.0, 0.91, 0.63) * (2.6 * uFlickerL);
    lColors[1] = vec3(1.0, 0.91, 0.63) * (2.6 * uFlickerR);
    lColors[2] = vec3(0.55, 0.68, 0.86) * 1.15;

    for (int i = 0; i < 3; i++) {
      vec3 dL = lPositions[i] - vWorldPos;
      float dist = length(dL);
      vec3 L = dL / max(dist, 0.001);
      float atten = 1.0 / (1.0 + 0.36 * dist + 0.24 * dist * dist);
      // Approximate soft architectural recess / doorway shadowing for lanterns
      float sh = 1.0;
      if (i < 2 && vWorldPos.y > 0.8 && vWorldPos.y < 2.25 && abs(vWorldPos.x) > 1.28 && vWorldPos.z < -0.56) {
        sh = 0.28; // Recessed window louver shadow
      }
      vec3 H = normalize(V + L);
      float ndl = max(dot(N, L), 0.0);
      float wrapNdl = max((dot(N, L) + uSubsurface * 0.55) / (1.0 + uSubsurface * 0.55), 0.0);
      float ndv = max(dot(N, V), 0.001);
      float ndh = max(dot(N, H), 0.0);
      float hdv = max(dot(H, V), 0.0);

      vec3 F = F0 + (1.0 - F0) * pow(1.0 - hdv, 5.0);
      float D = ggxD(ndh, rough);
      float G = schlickG1(ndv, rough) * schlickG1(max(ndl, 0.001), rough);
      vec3 spec = (D * G * F) / (4.0 * ndv * max(ndl, 0.001) + 0.001);
      vec3 kD = (1.0 - F) * (1.0 - uMetallic);
      vec3 diff = kD * albedo / 3.14159265;
      vec3 sssTint = vec3(0.95, 0.42, 0.32) * uSubsurface * 0.14 * wrapNdl;
      totalLight += (diff * wrapNdl + spec * ndl + sssTint) * lColors[i] * atten * sh;
    }

    // Warm subtle lantern rim behind outer characters & crisp silhouette separation
    float fresnelRim = pow(1.0 - max(dot(N, V), 0.0), 3.4);
    float sideWarm = smoothstep(0.35, 1.4, abs(vWorldPos.x)) * smoothstep(0.5, 1.9, vWorldPos.y);
    totalLight += vec3(0.98, 0.86, 0.52) * fresnelRim * sideWarm * 0.24;
    totalLight += vec3(0.45, 0.58, 0.78) * fresnelRim * (1.0 - sideWarm) * 0.12;

    if (uEmissive > 0.001) {
      totalLight += albedo * uEmissive;
    }

    // Subtle atmospheric fog blend
    float camDist = length(uCamPos - vWorldPos);
    float fogF = smoothstep(4.8, 11.5, camDist) * 0.42;
    vec3 col = mix(totalLight, vec3(0.24, 0.32, 0.44), fogF);

    // Filmic tone curve + soft edge vignette + subtle indie CGI film grain
    col = col / (col + vec3(0.85));
    col = pow(max(col, vec3(0.0)), vec3(1.0 / 2.15));

    float grain = (hash12(gl_FragCoord.xy + fract(uTime * 19.7) * 97.0) - 0.5) * 0.022;
    col += grain;
    outColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }`;

  const FX_VERT = `#version 300 es
  precision highp float;
  layout(location=0) in vec3 aPos;
  layout(location=1) in vec2 aUv;
  uniform mat4 uProj;
  uniform mat4 uView;
  uniform mat4 uModel;
  out vec2 vUv;
  void main() {
    vUv = aUv;
    gl_Position = uProj * uView * uModel * vec4(aPos, 1.0);
  }`;

  const FX_FRAG = `#version 300 es
  precision highp float;
  in vec2 vUv;
  uniform sampler2D uTex;
  uniform vec4 uTint;
  uniform vec2 uScroll;
  uniform float uMode; // 0 = mist texture, 1 = soft radial glow, 2 = rain streak
  out vec4 outColor;
  void main() {
    if (uMode > 1.5) {
      float alpha = (1.0 - abs(vUv.x * 2.0 - 1.0)) * sin(vUv.y * 3.14159);
      outColor = vec4(uTint.rgb, uTint.a * alpha);
    } else if (uMode > 0.5) {
      float d = length(vUv - vec2(0.5));
      float glow = exp(-d * d * 10.5);
      outColor = vec4(uTint.rgb, uTint.a * glow);
    } else {
      vec4 t1 = texture(uTex, vUv * 1.4 + uScroll);
      vec4 t2 = texture(uTex, vUv * 2.1 - uScroll * 0.7);
      float m = clamp((t1.a + t2.a) * 0.75, 0.0, 1.0);
      outColor = vec4(uTint.rgb, uTint.a * m);
    }
  }`;

  // =========================================================================
  // 5. MODULAR SCENE ENGINE CLASS
  // =========================================================================
  class Horror3DSceneRenderer {
    constructor() {
      this.canvas = document.createElement('canvas');
      this.gl = null;
      this.ready = false;
      this.failed = false;
      this.textures = {};
      this.meshes = {};
      this.rainData = null;
      this._initGL();
    }

    _compileShader(type, src) {
      const gl = this.gl;
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        const msg = gl.getShaderInfoLog(sh) || 'Shader error';
        gl.deleteShader(sh);
        throw new Error(msg);
      }
      return sh;
    }

    _linkProgram(vSrc, fSrc) {
      const gl = this.gl;
      const prog = gl.createProgram();
      gl.attachShader(prog, this._compileShader(gl.VERTEX_SHADER, vSrc));
      gl.attachShader(prog, this._compileShader(gl.FRAGMENT_SHADER, fSrc));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(prog) || 'Link error');
      }
      return prog;
    }

    _uploadMesh(buf) {
      const gl = this.gl;
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const count = buf.pos.length / 3;
      const interleaved = new Float32Array(count * 9);
      for (let i = 0; i < count; i++) {
        interleaved[i * 9 + 0] = buf.pos[i * 3 + 0];
        interleaved[i * 9 + 1] = buf.pos[i * 3 + 1];
        interleaved[i * 9 + 2] = buf.pos[i * 3 + 2];
        interleaved[i * 9 + 3] = buf.norm[i * 3 + 0];
        interleaved[i * 9 + 4] = buf.norm[i * 3 + 1];
        interleaved[i * 9 + 5] = buf.norm[i * 3 + 2];
        interleaved[i * 9 + 6] = buf.uv[i * 2 + 0];
        interleaved[i * 9 + 7] = buf.uv[i * 2 + 1];
        interleaved[i * 9 + 8] = buf.ao[i];
      }
      const vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, interleaved, gl.STATIC_DRAW);
      const stride = 9 * 4;
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 12);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 24);
      gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 32);

      const use32 = count > 65535;
      const ibo = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, use32 ? new Uint32Array(buf.idx) : new Uint16Array(buf.idx), gl.STATIC_DRAW);
      gl.bindVertexArray(null);
      return { vao, count: buf.idx.length, idxType: use32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT };
    }

    _uploadTexture(canvasEl, repeat = true) {
      const gl = this.gl;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvasEl);
      gl.generateMipmap(gl.TEXTURE_2D);
      const wrap = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return tex;
    }

    _initGL() {
      try {
        const gl = this.canvas.getContext('webgl2', {
          alpha: false,
          antialias: true,
          preserveDrawingBuffer: true,
          powerPreference: 'high-performance'
        });
        if (!gl) {
          this.failed = true;
          return;
        }
        this.gl = gl;
        this.pbrProg = this._linkProgram(PBR_VERT, PBR_FRAG);
        this.fxProg = this._linkProgram(FX_VERT, FX_FRAG);
        this._cacheUniforms();
        this._buildAssets();
        this.ready = true;
      } catch (err) {
        this.failed = true;
      }
    }

    _cacheUniforms() {
      const gl = this.gl;
      this.u = {};
      ['uProj','uView','uModel','uCamPos','uBaseColor','uRoughness','uMetallic','uSubsurface','uEmissive','uBumpStrength','uUseTex','uTex','uFlickerL','uFlickerR','uDoorShadow','uTime'].forEach(n => {
        this.u[n] = gl.getUniformLocation(this.pbrProg, n);
      });
      this.fxU = {};
      ['uProj','uView','uModel','uTex','uTint','uScroll','uMode'].forEach(n => {
        this.fxU[n] = gl.getUniformLocation(this.fxProg, n);
      });
    }

    _buildAssets() {
      // Textures
      this.textures.brick = this._uploadTexture(ProceduralTextures.createBrickPlasterTexture(), true);
      this.textures.slate = this._uploadTexture(ProceduralTextures.createSlateWainscotTexture(), true);
      this.textures.cobaltWood = this._uploadTexture(ProceduralTextures.createCobaltWoodTexture(), false);
      this.textures.ribbonBlue = this._uploadTexture(ProceduralTextures.createRibbonStripeTexture('#24417A', '#DCE4F0'), false);
      this.textures.ribbonPlum = this._uploadTexture(ProceduralTextures.createRibbonStripeTexture('#5E2D6D', '#E4D8EE'), false);
      this.textures.mist = this._uploadTexture(ProceduralTextures.createMistNoiseTexture(), true);

      // Architecture: Upper Taupe Brick Wall (split around center open doorway x: -0.78..0.78, y: 0..2.22)
      const wallBuf = MeshBuilder.createBuffer();
      MeshBuilder.addBox(wallBuf, -2.04, 2.30, -0.82, 2.52, 2.30, 0.24, 1.0, [2.2, 2.0]); // Left upper wall (behind left louver recess too)
      MeshBuilder.addBox(wallBuf,  2.04, 2.30, -0.82, 2.52, 2.30, 0.24, 1.0, [2.2, 2.0]); // Right upper wall
      MeshBuilder.addBox(wallBuf,  0.00, 2.86, -0.82, 1.60, 1.24, 0.24, 1.0, [1.4, 1.1]); // Lintel header above doorway
      this.meshes.upperWall = this._uploadMesh(wallBuf);

      // Lower wall wainscoting (slate-teal concrete + wet dark courtyard floor)
      const wainscotBuf = MeshBuilder.createBuffer();
      MeshBuilder.addBox(wainscotBuf, -2.04, 0.58, -0.78, 2.52, 1.16, 0.28, 0.92, [2.0, 1.0]);
      MeshBuilder.addBox(wainscotBuf,  2.04, 0.58, -0.78, 2.52, 1.16, 0.28, 0.92, [2.0, 1.0]);
      MeshBuilder.addBox(wainscotBuf,  0.00, -0.02, 0.55, 8.20, 0.06, 4.40, 0.85, [4.0, 3.0]); // Floor
      this.meshes.wainscot = this._uploadMesh(wainscotBuf);

      // Doorway misty interior backdrop box
      const interiorBuf = MeshBuilder.createBuffer();
      MeshBuilder.addBox(interiorBuf, 0.0, 1.15, -1.65, 1.80, 2.45, 0.12, 0.88, [1, 1]);
      MeshBuilder.addBox(interiorBuf, -0.84, 1.15, -1.25, 0.14, 2.45, 0.86, 0.72, [1, 1]);
      MeshBuilder.addBox(interiorBuf,  0.84, 1.15, -1.25, 0.14, 2.45, 0.86, 0.72, [1, 1]);
      this.meshes.doorInterior = this._uploadMesh(interiorBuf);

      // Cobalt doorway outer frame
      const doorFrameBuf = MeshBuilder.createBuffer();
      MeshBuilder.addBox(doorFrameBuf, -0.82, 1.16, -0.66, 0.14, 2.34, 0.20, 0.96, [0.2, 2.0]);
      MeshBuilder.addBox(doorFrameBuf,  0.82, 1.16, -0.66, 0.14, 2.34, 0.20, 0.96, [0.2, 2.0]);
      MeshBuilder.addBox(doorFrameBuf,  0.00, 2.30, -0.64, 1.80, 0.16, 0.22, 0.96, [1.5, 0.2]);
      this.meshes.doorFrame = this._uploadMesh(doorFrameBuf);

      // Single Cobalt Door Leaf mesh (hinged around x=0 in local space: goes from x=0 to x=0.74)
      const doorLeafBuf = MeshBuilder.createBuffer();
      MeshBuilder.addBox(doorLeafBuf, 0.37, 1.12, 0.0, 0.74, 2.22, 0.07, 0.98, [1, 1]);
      [0.32, 1.12, 1.92].forEach(ry => {
        MeshBuilder.addBox(doorLeafBuf, 0.37, ry, 0.04, 0.72, 0.09, 0.03, 0.92, [1, 0.15]);
      });
      this.meshes.doorLeaf = this._uploadMesh(doorLeafBuf);

      // Dark rivet studs on door crossbars (separate low-roughness iron mesh per leaf)
      const rivetBuf = MeshBuilder.createBuffer();
      [0.32, 1.12, 1.92].forEach(ry => {
        [0.09, 0.28, 0.48, 0.65].forEach(rx => {
          MeshBuilder.addSphere(rivetBuf, rx, ry, 0.06, 0.017, 0.017, 0.012, 8, 6);
        });
      });
      this.meshes.doorRivets = this._uploadMesh(rivetBuf);

      // Recessed left & right windows + charcoal-teal louver slats
      const winBuf = MeshBuilder.createBuffer();
      [-1.92, 1.92].forEach(wx => {
        // Window cavity back & sill
        MeshBuilder.addBox(winBuf, wx, 1.54, -0.71, 0.88, 1.32, 0.06, 0.45);
        MeshBuilder.addBox(winBuf, wx, 2.23, -0.64, 0.98, 0.08, 0.18, 0.86);
        MeshBuilder.addBox(winBuf, wx, 0.86, -0.64, 0.98, 0.08, 0.18, 0.86);
        MeshBuilder.addBox(winBuf, wx - 0.46, 1.54, -0.64, 0.08, 1.34, 0.18, 0.84);
        MeshBuilder.addBox(winBuf, wx + 0.46, 1.54, -0.64, 0.08, 1.34, 0.18, 0.84);
        // Vertical center mullion + 8 angled wooden louver slats per bay
        MeshBuilder.addBox(winBuf, wx, 1.54, -0.64, 0.05, 1.28, 0.08, 0.72);
        for (let s = 0; s < 8; s++) {
          const sy = 0.98 + s * 0.155;
          MeshBuilder.addBox(winBuf, wx - 0.21, sy, -0.65, 0.36, 0.045, 0.075, 0.68);
          MeshBuilder.addBox(winBuf, wx + 0.21, sy, -0.65, 0.36, 0.045, 0.075, 0.68);
        }
      });
      this.meshes.windows = this._uploadMesh(winBuf);

      // Lantern caps (wooden boxy frames) & glowing lantern glass panes
      const lFrameBuf = MeshBuilder.createBuffer();
      const lGlassBuf = MeshBuilder.createBuffer();
      [-0.98, 0.98].forEach(lx => {
        MeshBuilder.addBox(lFrameBuf, lx, 2.34, -0.54, 0.26, 0.06, 0.26, 0.95);
        MeshBuilder.addBox(lFrameBuf, lx, 2.02, -0.54, 0.22, 0.05, 0.22, 0.95);
        MeshBuilder.addBox(lFrameBuf, lx - 0.10, 2.18, -0.44, 0.03, 0.28, 0.03, 0.9);
        MeshBuilder.addBox(lFrameBuf, lx + 0.10, 2.18, -0.44, 0.03, 0.28, 0.03, 0.9);
        MeshBuilder.addBox(lGlassBuf, lx, 2.18, -0.54, 0.18, 0.26, 0.18, 1.0);
      });
      this.meshes.lanternFrames = this._uploadMesh(lFrameBuf);
      this.meshes.lanternGlass = this._uploadMesh(lGlassBuf);

      // Single matte sphere mesh (reused for alternating mustard & burgundy garland spheres + irises)
      const sphBuf = MeshBuilder.createBuffer();
      MeshBuilder.addSphere(sphBuf, 0, 0, 0, 1, 1, 1, 14, 10);
      this.meshes.unitSphere = this._uploadMesh(sphBuf);

      // Single catenary string rope
      const cordBuf = MeshBuilder.createBuffer();
      MeshBuilder.addBox(cordBuf, 0, 0, 0, 1.0, 0.012, 0.012, 0.85);
      this.meshes.cord = this._uploadMesh(cordBuf);

      // Character modular component meshes
      const gownBuf = MeshBuilder.createBuffer();
      MeshBuilder.addFlutedGown(gownBuf, 0);
      MeshBuilder.addTorus(gownBuf, 0, 0.02, 0.0, 0.34, 0.022, 26, 8, 0, 0.82); // Heavy hem fold
      // Arms attached nicely from shoulders
      const leftHand = MeshBuilder.addSleeveAndArm(gownBuf, -1);
      const rightHand = MeshBuilder.addSleeveAndArm(gownBuf, 1);
      this.meshes.charGown = this._uploadMesh(gownBuf);

      // Bulky ribbed neck cowl + rolled headgear toroid + back headveil
      const cowlBuf = MeshBuilder.createBuffer();
      MeshBuilder.addTorus(cowlBuf, 0, 1.40, 0.01, 0.118, 0.042, 22, 10, 0.08, 0.86);
      MeshBuilder.addTorus(cowlBuf, 0, 1.46, 0.02, 0.110, 0.038, 22, 10, 0.08, 0.90);
      MeshBuilder.addTorus(cowlBuf, 0, 1.51, 0.02, 0.104, 0.034, 22, 10, 0.08, 0.92);
      // Rolled headgear halo crown framing brow
      MeshBuilder.addTorus(cowlBuf, 0, 1.78, -0.01, 0.145, 0.038, 24, 12, -0.22, 0.95);
      MeshBuilder.addSphere(cowlBuf, 0, 1.66, -0.04, 0.155, 0.175, 0.155, 18, 12, (nx, ny, nz) => nz > 0.25 ? 0.65 : 0.94);
      this.meshes.charCowlHeadgear = this._uploadMesh(cowlBuf);

      // Draped left + right shoulder ribbons
      const ribBuf = MeshBuilder.createBuffer();
      MeshBuilder.addDrapedRibbon(ribBuf, -1);
      MeshBuilder.addDrapedRibbon(ribBuf, 1);
      this.meshes.charRibbons = this._uploadMesh(ribBuf);

      // 4 thin metallic gold wrist cuff bands per wrist
      const cuffBuf = MeshBuilder.createBuffer();
      [-1, 1].forEach(side => {
        const wx = side * 0.314, wz = 0.072;
        for (let b = 0; b < 4; b++) {
          MeshBuilder.addTorus(cuffBuf, wx, 0.72 + b * 0.021, wz, 0.049, 0.0068, 18, 8, 0, 1.0);
        }
      });
      this.meshes.charGoldCuffs = this._uploadMesh(cuffBuf);

      // Sculpted clay face + hands + neck
      const skinBuf = MeshBuilder.createBuffer();
      MeshBuilder.addSculptedHead(skinBuf, 1.66);
      MeshBuilder.addSphere(skinBuf, leftHand.handX, leftHand.handY, leftHand.handZ, 0.038, 0.050, 0.032, 12, 10);
      MeshBuilder.addSphere(skinBuf, rightHand.handX, rightHand.handY, rightHand.handZ, 0.038, 0.050, 0.032, 12, 10);
      this.meshes.charSkin = this._uploadMesh(skinBuf);

      // Visible sclera eyeballs + dark irises/pupils
      const scleraBuf = MeshBuilder.createBuffer();
      MeshBuilder.addSphere(scleraBuf, -0.044, 1.678, 0.116, 0.025, 0.022, 0.018, 14, 10);
      MeshBuilder.addSphere(scleraBuf,  0.044, 1.678, 0.116, 0.025, 0.022, 0.018, 14, 10);
      this.meshes.charSclera = this._uploadMesh(scleraBuf);

      const irisBuf = MeshBuilder.createBuffer();
      MeshBuilder.addSphere(irisBuf, -0.044, 1.678, 0.130, 0.012, 0.012, 0.008, 12, 8);
      MeshBuilder.addSphere(irisBuf,  0.044, 1.678, 0.130, 0.012, 0.012, 0.008, 12, 8);
      this.meshes.charIrises = this._uploadMesh(irisBuf);

      //FX Quad (-0.5..0.5 x -0.5..0.5)
      const quadBuf = MeshBuilder.createBuffer();
      MeshBuilder.addBox(quadBuf, 0, 0, 0, 1, 1, 0.001, 1.0, [1, 1]);
      // Keep only first front quad face (6 indices)
      quadBuf.idx = quadBuf.idx.slice(0, 6);
      this.meshes.quad = this._uploadMesh(quadBuf);

      // Pre-seeded deterministic rain particle descriptors across 3 depth planes
      this.rainData = [];
      for (let i = 0; i < 84; i++) {
        this.rainData.push({
          x: (hash2D(i, 1.1) - 0.5) * 4.8,
          ySeed: hash2D(i, 3.7),
          z: -0.2 + hash2D(i, 5.9) * 3.1,
          speed: 3.4 + hash2D(i, 8.3) * 1.6,
          len: 0.16 + hash2D(i, 12.4) * 0.14
        });
      }
    }

    _drawPBR(mesh, modelMat, opts) {
      const gl = this.gl;
      const u = this.u;
      gl.uniformMatrix4fv(u.uModel, false, modelMat);
      gl.uniform3fv(u.uBaseColor, opts.color || [1, 1, 1]);
      gl.uniform1f(u.uRoughness, opts.roughness ?? 0.85);
      gl.uniform1f(u.uMetallic, opts.metallic ?? 0.0);
      gl.uniform1f(u.uSubsurface, opts.subsurface ?? 0.0);
      gl.uniform1f(u.uEmissive, opts.emissive ?? 0.0);
      gl.uniform1f(u.uBumpStrength, opts.bump ?? 0.0);
      if (opts.tex) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, opts.tex);
        gl.uniform1i(u.uTex, 0);
        gl.uniform1f(u.uUseTex, 1.0);
      } else {
        gl.uniform1f(u.uUseTex, 0.0);
      }
      gl.bindVertexArray(mesh.vao);
      gl.drawElements(gl.TRIANGLES, mesh.count, mesh.idxType, 0);
    }

    _renderFigure(xPos, zPos, rotY, swayPhase, t, matScheme) {
      const breathe = Math.sin(t * 1.6 + swayPhase) * 0.008;
      const m = Math3D.mat4TRS([xPos, breathe, zPos], rotY, 0, [1.0, 1.0, 1.0]);
      // Pleated gown + arms
      this._drawPBR(this.meshes.charGown, m, { color: matScheme.gown, roughness: 0.90, bump: 0.15 });
      // Cowl & rolled headgear
      this._drawPBR(this.meshes.charCowlHeadgear, m, { color: matScheme.cowl, roughness: 0.88 });
      // Draped shoulder ribbons with striped ends
      this._drawPBR(this.meshes.charRibbons, m, { color: [1, 1, 1], roughness: 0.86, tex: matScheme.ribbonTex });
      // Gold wrist cuff bands (metallic 0.90, roughness 0.24)
      this._drawPBR(this.meshes.charGoldCuffs, m, { color: [0.85, 0.69, 0.24], roughness: 0.24, metallic: 0.92 });
      // Matte subsurface skin head + hands
      this._drawPBR(this.meshes.charSkin, m, { color: [0.86, 0.66, 0.52], roughness: 0.78, subsurface: 0.85 });
      // Wide staring eyes (sclera + dark iris)
      this._drawPBR(this.meshes.charSclera, m, { color: [0.95, 0.95, 0.93], roughness: 0.28, subsurface: 0.2 });
      this._drawPBR(this.meshes.charIrises, m, { color: [0.10, 0.07, 0.05], roughness: 0.16 });
    }

    renderSceneToTarget(targetCanvasOrCtx, t = 0, opts = {}) {
      const width = Math.max(240, Math.round(opts.width || 720));
      const height = Math.max(240, Math.round(opts.height || 1280));
      const duration = Math.max(1.0, Number(opts.duration) || 12.0);
      const aspect = width / height;

      if (!this.ready || this.failed) {
        this._renderFallback2D(targetCanvasOrCtx, width, height, t, duration, opts);
        return;
      }

      if (this.canvas.width !== width || this.canvas.height !== height) {
        this.canvas.width = width;
        this.canvas.height = height;
      }

      const gl = this.gl;
      gl.viewport(0, 0, width, height);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.clearColor(0.08, 0.11, 0.16, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

      // Gentle 2–4% slow camera dolly push-in
      const progress = Math3D.clamp(t / duration, 0, 1);
      const isWide = aspect > 1.05;
      const baseZ = isWide ? 4.35 : 5.45;
      const camZ = baseZ * (1.0 - 0.036 * Math3D.smoothstep(0, 1, progress));
      const camY = 1.44 + Math.sin(t * 0.65) * 0.01;
      const camX = Math.sin(t * 0.42) * 0.025;
      const fovRad = (isWide ? 42 : 44) * (Math.PI / 180);

      const proj = Math3D.mat4Perspective(fovRad, aspect, 0.2, 30.0);
      const view = Math3D.mat4LookAt([camX, camY, camZ], [0, 1.32, 0.0], [0, 1, 0]);

      const flickerL = 0.94 + Math.sin(t * 7.3) * 0.05 + Math.cos(t * 13.1) * 0.03;
      const flickerR = 0.95 + Math.cos(t * 6.8 + 1.1) * 0.05 + Math.sin(t * 11.7) * 0.03;

      gl.useProgram(this.pbrProg);
      gl.uniformMatrix4fv(this.u.uProj, false, proj);
      gl.uniformMatrix4fv(this.u.uView, false, view);
      gl.uniform3f(this.u.uCamPos, camX, camY, camZ);
      gl.uniform1f(this.u.uFlickerL, flickerL);
      gl.uniform1f(this.u.uFlickerR, flickerR);
      gl.uniform1f(this.u.uDoorShadow, 1.0);
      gl.uniform1f(this.u.uTime, t);

      const idMat = Math3D.mat4Identity();

      // 1. Architecture
      this._drawPBR(this.meshes.upperWall, idMat, { color: [0.96, 0.92, 0.89], roughness: 0.92, bump: 1.45, tex: this.textures.brick });
      this._drawPBR(this.meshes.wainscot, idMat, { color: [0.94, 0.98, 1.0], roughness: 0.85, bump: 0.55, tex: this.textures.slate });
      this._drawPBR(this.meshes.doorInterior, idMat, { color: [0.32, 0.42, 0.54], roughness: 0.92 });
      this._drawPBR(this.meshes.doorFrame, idMat, { color: [0.08, 0.29, 0.56], roughness: 0.82 });
      this._drawPBR(this.meshes.windows, idMat, { color: [0.11, 0.17, 0.20], roughness: 0.86 });

      // Center double doors opened outward (cobalt blue matte #144A8E + iron rivets)
      const doorAngle = 1.04; // ~60 deg open
      const doorLeftM = Math3D.mat4TRS([-0.74, 0, -0.60], -doorAngle, 0, 1);
      this._drawPBR(this.meshes.doorLeaf, doorLeftM, { color: [1.0, 1.0, 1.0], roughness: 0.80, bump: 0.45, tex: this.textures.cobaltWood });
      this._drawPBR(this.meshes.doorRivets, doorLeftM, { color: [0.12, 0.15, 0.18], roughness: 0.42, metallic: 0.65 });

      const doorRightM = Math3D.mat4TRS([0.74, 0, -0.60], Math.PI + doorAngle, 0, 1);
      this._drawPBR(this.meshes.doorLeaf, doorRightM, { color: [1.0, 1.0, 1.0], roughness: 0.80, bump: 0.45, tex: this.textures.cobaltWood });
      this._drawPBR(this.meshes.doorRivets, doorRightM, { color: [0.12, 0.15, 0.18], roughness: 0.42, metallic: 0.65 });

      // Boxy wooden-capped lanterns (#F8E9A1 emissive core)
      this._drawPBR(this.meshes.lanternFrames, idMat, { color: [0.32, 0.21, 0.14], roughness: 0.82 });
      this._drawPBR(this.meshes.lanternGlass, idMat, { color: [0.97, 0.91, 0.63], roughness: 0.35, emissive: 0.92 * flickerL });

      // 2. Catenary Garlands (alternating muted mustard #B29642 & dusty burgundy #5E2832 with micro-sway)
      const garlandBays = [
        { x0: -2.45, x1: -1.38, y0: 2.48, sag: 0.24, z: -0.60, count: 11 },
        { x0: -0.94, x1:  0.94, y0: 2.54, sag: 0.26, z: -0.56, count: 17 },
        { x0:  1.38, x1:  2.45, y0: 2.48, sag: 0.24, z: -0.60, count: 11 }
      ];
      garlandBays.forEach((bay, bi) => {
        for (let i = 0; i < bay.count; i++) {
          const u = i / (bay.count - 1);
          const gx = bay.x0 + (bay.x1 - bay.x0) * u;
          const arch = 4 * u * (1 - u);
          const swayX = Math.sin(t * 2.1 + bi + i * 0.4) * 0.014 * arch;
          const swayZ = Math.cos(t * 1.7 + bi + i * 0.3) * 0.010 * arch;
          const gy = bay.y0 - bay.sag * arch;
          const isMustard = i % 2 === 0;
          const col = isMustard ? [0.70, 0.59, 0.26] : [0.37, 0.16, 0.20];
          const sm = Math3D.mat4TRS([gx + swayX, gy, bay.z + swayZ], 0, 0, [0.052, 0.056, 0.052]);
          this._drawPBR(this.meshes.unitSphere, sm, { color: col, roughness: 0.90 });
        }
      });

      // 3. Three Symmetrical Stiffly Standing Figures (Left & Right: Navy Indigo; Center: Royal Plum)
      const navyScheme = { gown: [0.12, 0.21, 0.39], cowl: [0.10, 0.18, 0.34], ribbonTex: this.textures.ribbonBlue };
      const plumScheme = { gown: [0.31, 0.14, 0.36], cowl: [0.27, 0.11, 0.32], ribbonTex: this.textures.ribbonPlum };
      this._renderFigure(-1.12, 0.18,  0.04, 0.0, t, navyScheme);
      this._renderFigure( 0.00, 0.05,  0.00, 2.1, t, plumScheme);
      this._renderFigure( 1.12, 0.18, -0.04, 4.2, t, navyScheme);

      // 4. Transparent Volumetric Mist, Lantern Glow Halos, & Multi-Layer Diagonal Rain
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.useProgram(this.fxProg);
      gl.uniformMatrix4fv(this.fxU.uProj, false, proj);
      gl.uniformMatrix4fv(this.fxU.uView, false, view);

      // Doorway drifting mist planes
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.textures.mist);
      gl.uniform1i(this.fxU.uTex, 0);
      gl.uniform1f(this.fxU.uMode, 0.0);
      gl.uniform4f(this.fxU.uTint, 0.62, 0.72, 0.85, 0.36);
      gl.uniform2f(this.fxU.uScroll, t * 0.045, t * 0.012);
      gl.uniformMatrix4fv(this.fxU.uModel, false, Math3D.mat4TRS([0, 1.12, -0.95], 0, 0, [1.55, 2.25, 1]));
      gl.bindVertexArray(this.meshes.quad.vao);
      gl.drawElements(gl.TRIANGLES, this.meshes.quad.count, this.meshes.quad.idxType, 0);

      // Lantern soft cream glow sprites
      gl.uniform1f(this.fxU.uMode, 1.0);
      [-0.98, 0.98].forEach((lx, idx) => {
        const fl = idx === 0 ? flickerL : flickerR;
        gl.uniform4f(this.fxU.uTint, 0.97, 0.91, 0.63, 0.42 * fl);
        gl.uniformMatrix4fv(this.fxU.uModel, false, Math3D.mat4TRS([lx, 2.18, -0.34], 0, 0, [0.95, 0.95, 1]));
        gl.drawElements(gl.TRIANGLES, this.meshes.quad.count, this.meshes.quad.idxType, 0);
      });

      // Multi-layer diagonal rain streaks
      gl.uniform1f(this.fxU.uMode, 2.0);
      gl.uniform4f(this.fxU.uTint, 0.76, 0.84, 0.94, 0.24);
      for (let i = 0; i < this.rainData.length; i++) {
        const rd = this.rainData[i];
        const fall = (rd.ySeed + t * rd.speed) % 1.0;
        const ry = 3.2 - fall * 3.5;
        const rx = rd.x - fall * 0.35;
        const rm = Math3D.mat4TRS([rx, ry, rd.z], 0, 0.0, [0.011, rd.len, 1]);
        // Slight 7-deg diagonal tilt via shear in screen/world
        rm[4] = 0.12 * rd.len;
        gl.uniformMatrix4fv(this.fxU.uModel, false, rm);
        gl.drawElements(gl.TRIANGLES, this.meshes.quad.count, this.meshes.quad.idxType, 0);
      }

      gl.depthMask(true);
      gl.disable(gl.BLEND);

      // Copy crisp WebGL2 PBR render onto caller's 2D canvas/context + edge vignette + optional 2D HUD
      this._compositeToTarget(targetCanvasOrCtx, width, height, t, opts);
    }

    _compositeToTarget(targetCanvasOrCtx, width, height, t, opts) {
      let ctx = targetCanvasOrCtx;
      if (targetCanvasOrCtx && typeof targetCanvasOrCtx.getContext === 'function') {
        ctx = targetCanvasOrCtx.getContext('2d');
      }
      if (!ctx || typeof ctx.drawImage !== 'function') return;

      const destW = (opts && opts.destWidth) || (ctx.canvas ? ctx.canvas.width : width);
      const destH = (opts && opts.destHeight) || (ctx.canvas ? ctx.canvas.height : height);
      ctx.drawImage(this.canvas, 0, 0, destW, destH);

      // Subtle edge vignette framing the 3D scene
      const vig = ctx.createRadialGradient(
        destW * 0.5, destH * 0.45, Math.min(destW, destH) * 0.28,
        destW * 0.5, destH * 0.5, Math.max(destW, destH) * 0.72
      );
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(0.7, 'rgba(4,8,16,0.12)');
      vig.addColorStop(1, 'rgba(2,6,14,0.46)');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, destW, destH);

      if (opts && opts.showHudOverlay) {
        drawHorrorSubtitleHUD(ctx, destW, destH, t, opts);
      }
    }

    _renderFallback2D(targetCanvasOrCtx, width, height, t, duration, opts) {
      let ctx = targetCanvasOrCtx;
      if (targetCanvasOrCtx && typeof targetCanvasOrCtx.getContext === 'function') {
        ctx = targetCanvasOrCtx.getContext('2d');
      }
      if (!ctx || typeof ctx.fillRect !== 'function') return;
      // Rich volumetric Canvas2D fallback for software/headless environments
      const g = ctx.createLinearGradient(0, 0, 0, height);
      g.addColorStop(0, '#5A433A');
      g.addColorStop(0.62, '#354952');
      g.addColorStop(1, '#1C272E');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#144A8E';
      ctx.fillRect(width * 0.34, height * 0.18, width * 0.32, height * 0.48);
      if (opts && opts.showHudOverlay) drawHorrorSubtitleHUD(ctx, width, height, t, opts);
    }
  }

  /**
   * Optional 2D Subtitle HUD Overlay (separate crisp layer):
   * Line 1: "On that dark rainy night," (white bold sans-serif)
   * Line 2: "three" (#F5C518 warm yellow) + " mysterious shadows" (white)
   */
  function drawHorrorSubtitleHUD(ctx, width, height, t = 0, opts = {}) {
    if (!ctx) return;
    const fadeIn = Math3D.smoothstep(0.15, 0.85, t);
    if (fadeIn <= 0.01) return;

    const line1 = (opts && opts.hudLine1) || 'On that dark rainy night,';
    const hlWord = (opts && opts.hudHighlightWord) || 'three';
    const line2Rest = (opts && opts.hudLine2Rest) || ' mysterious shadows';

    const scale = Math.min(width / 360, height / 360);
    const fs = Math.max(13, Math.round(18 * scale));
    const yBase = height * (width > height ? 0.84 : 0.85);

    ctx.save();
    ctx.globalAlpha = fadeIn;
    ctx.font = `800 ${fs}px "Segoe UI", "Inter", system-ui, sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.88)';
    ctx.shadowBlur = Math.max(4, Math.round(6 * scale));
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.max(1.5, 2 * scale);

    // Line 1
    ctx.textAlign = 'center';
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(line1, width * 0.5, yBase - fs * 0.72);

    // Line 2 ("three" in #F5C518 + " mysterious shadows" in white)
    const w1 = ctx.measureText(hlWord).width;
    const w2 = ctx.measureText(line2Rest).width;
    const xStart = (width - (w1 + w2)) * 0.5;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#F5C518';
    ctx.fillText(hlWord, xStart, yBase + fs * 0.56);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(line2Rest, xStart + w1, yBase + fs * 0.56);
    ctx.restore();
  }

  let _sharedInstance = null;
  function getSharedRenderer() {
    if (!_sharedInstance && typeof document !== 'undefined') {
      _sharedInstance = new Horror3DSceneRenderer();
    }
    return _sharedInstance;
  }

  function render3DPBRHorrorScene(targetCanvasOrCtx, t = 0, opts = {}) {
    const renderer = getSharedRenderer();
    if (renderer) {
      renderer.renderSceneToTarget(targetCanvasOrCtx, t, opts);
    }
  }

  return {
    Math3D,
    ProceduralTextures,
    MeshBuilder,
    Horror3DSceneRenderer,
    getSharedRenderer,
    render3DPBRHorrorScene,
    drawHorrorSubtitleHUD
  };
});
