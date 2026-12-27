import * as THREE from 'three';

export const TAU = Math.PI * 2;
export const CHUNK_LEN = 120;
export const CHUNK_COUNT = 3;
export const TRACK_HALF_W = 2.4;
export const TEX_BASE = 'https://raw.githubusercontent.com/mrdoob/three.js/dev/examples/textures/';

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
export const smoothstepJS = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

export function hash2(ix, iy) {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263);
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
export function hash3(ix, iy, iz) {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 1442695041);
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
export function noise3D(x, y, z) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = fade(x - ix), fy = fade(y - iy), fz = fade(z - iz);
  const nx00 = lerp(hash3(ix, iy, iz), hash3(ix + 1, iy, iz), fx);
  const nx10 = lerp(hash3(ix, iy + 1, iz), hash3(ix + 1, iy + 1, iz), fx);
  const nx01 = lerp(hash3(ix, iy, iz + 1), hash3(ix + 1, iy, iz + 1), fx);
  const nx11 = lerp(hash3(ix, iy + 1, iz + 1), hash3(ix + 1, iy + 1, iz + 1), fx);
  return lerp(lerp(nx00, nx10, fy), lerp(nx01, nx11, fy), fz) * 2 - 1;
}
export function periodicFbmZ(x, lz, scaleX = 0.05, loopFreq = 1.0, oct = 4) {
  const ang = (-lz / CHUNK_LEN) * TAU * loopFreq;
  const cz = Math.cos(ang) * 2.2, sz = Math.sin(ang) * 2.2;
  let sum = 0, amp = 0.5, freq = 1, norm = 0;
  for (let i = 0; i < oct; i++) {
    sum += noise3D(x * scaleX * freq, cz * freq, sz * freq) * amp;
    norm += amp; amp *= 0.5; freq *= 2.05;
  }
  return sum / norm;
}
export function periodicRidgedZ(x, lz, scaleX = 0.035, loopFreq = 1.0, oct = 4) {
  const ang = (-lz / CHUNK_LEN) * TAU * loopFreq;
  const cz = Math.cos(ang) * 2.0, sz = Math.sin(ang) * 2.0;
  let sum = 0, amp = 0.55, freq = 1, norm = 0;
  for (let i = 0; i < oct; i++) {
    const n = 1.0 - Math.abs(noise3D(x * scaleX * freq, cz * freq, sz * freq));
    sum += n * n * amp; norm += amp; amp *= 0.48; freq *= 2.08;
  }
  return sum / norm;
}
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function worldElevation(worldIdx, z) {
  const p = (z / CHUNK_LEN) * TAU;
  switch (worldIdx) {
    case 0: return Math.sin(p) * 0.45 + Math.cos(p * 2) * 0.18;
    case 1: return Math.sin(p) * 3.1 + Math.sin(p * 2 + 0.6) * 1.15 + Math.cos(p * 3) * 0.35;
    case 2: return Math.sin(p) * 1.9 + Math.cos(p * 2 - 0.4) * 0.75;
    case 3: return Math.sin(p + 0.4) * 2.5 + Math.sin(p * 2) * 0.8;
    case 4: return Math.sin(p) * 1.45 + Math.cos(p * 2) * 0.55;
    case 5: return Math.sin(p) * 1.65 + Math.cos(p * 2 + 0.3) * 0.52;
    case 6: return Math.sin(p) * 0.45;
    case 7: return Math.sin(p) * 0.55 + Math.cos(p * 2) * 0.2;
    case 8: return Math.sin(p) * 0.9 + Math.cos(p * 2) * 0.35;
    case 9: return Math.sin(p) * 1.45 + Math.cos(p * 2) * 0.6;
    default: return 0;
  }
}
export function trailOffsetX(worldIdx, z) {
  const p = (z / CHUNK_LEN) * TAU;
  if (worldIdx === 1) return Math.sin(p) * 2.4 + Math.cos(p * 2) * 0.6;
  if (worldIdx === 2) return Math.sin(p + 0.5) * 2.8;
  if (worldIdx === 3) return Math.sin(p - 0.3) * 2.1;
  if (worldIdx === 4) return Math.sin(p) * 1.8;
  if (worldIdx === 5) return Math.sin(p - 0.2) * 1.6;
  return 0;
}
export function worldSlopePct(worldIdx, z) {
  return ((worldElevation(worldIdx, z - 1.0) - worldElevation(worldIdx, z + 1.0)) / 2.0) * 100.0;
}

// =========================================================================
// SOBEL HEIGHT-TO-NORMAL PBR TEXTURE GENERATOR (ZERO 404, TRUE MICRO-RELIEF)
// =========================================================================
export function makeCanvasTex(w, h, drawFn, rx = 1, ry = 1, srgb = true, aniso = 8) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  drawFn(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rx, ry);
  t.anisotropy = aniso;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function buildSobelNormalTex(size, heightFn, strength = 2.6, rx = 1, ry = 1, aniso = 8) {
  const hMap = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) hMap[y * size + x] = heightFn(x, y, size);
  }
  const c = document.createElement('canvas');
  c.width = size; c.height = size;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  const d = img.data;
  const sample = (x, y) => hMap[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (sample(x + 1, y) - sample(x - 1, y)) * strength;
      const dy = (sample(x, y + 1) - sample(x, y - 1)) * strength;
      const inv = 1 / Math.hypot(-dx, -dy, 1);
      const i = (y * size + x) * 4;
      d[i] = ((-dx * inv) * 0.5 + 0.5) * 255;
      d[i + 1] = ((-dy * inv) * 0.5 + 0.5) * 255;
      d[i + 2] = (inv * 0.5 + 0.5) * 255;
      d[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rx, ry);
  t.anisotropy = aniso;
  return t;
}

// =========================================================================
// UNREAL-STYLE LANDSCAPE AUTO-MATERIAL SHADER (SLOPE ROCK + ANTI-TILING!)
// =========================================================================
export function applyUELandscapeShader(mat, opts = {}) {
  const rockCol = new THREE.Color(opts.rockColor ?? 0x625e59);
  const snowCol = new THREE.Color(opts.snowColor ?? 0xeef6ff);
  const slopeStart = opts.slopeStart ?? 0.62;
  const slopeEnd = opts.slopeEnd ?? 0.84;
  const snowHeight = opts.snowHeight ?? 999.0;
  const macroAmt = opts.macroStrength ?? 0.24;

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uUERockCol = { value: rockCol };
    shader.uniforms.uUESnowCol = { value: snowCol };
    shader.uniforms.uUESlope = { value: new THREE.Vector2(slopeStart, slopeEnd) };
    shader.uniforms.uUESnowH = { value: snowHeight };
    shader.uniforms.uUEMacro = { value: macroAmt };

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec3 vUEWorldPos;
        varying vec3 vUEWorldNormal;`)
      .replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
        vUEWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vUEWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`);

    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform vec3 uUERockCol;
        uniform vec3 uUESnowCol;
        uniform vec2 uUESlope;
        uniform float uUESnowH;
        uniform float uUEMacro;
        varying vec3 vUEWorldPos;
        varying vec3 vUEWorldNormal;
        float ueHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float ueNoise(vec2 p) {
          vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(ueHash(i), ueHash(i + vec2(1.0, 0.0)), f.x),
                     mix(ueHash(i + vec2(0.0, 1.0)), ueHash(i + vec2(1.0, 1.0)), f.x), f.y);
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 ueN = normalize(vUEWorldNormal);
        // Dual-scale anti-tiling macro break-up (eliminates repetitive squares!)
        float nBig = ueNoise(vUEWorldPos.xz * 0.045);
        float nMid = ueNoise(vUEWorldPos.xz * 0.19);
        float macro = mix(nBig, nMid, 0.42);
        diffuseColor.rgb *= mix(1.0 - uUEMacro, 1.0 + uUEMacro * 0.85, macro);
        // Slope-based cliff rock splatting (UE Landscape Auto-Material)
        float rockMask = 1.0 - smoothstep(uUESlope.x, uUESlope.y, ueN.y);
        float strata = 0.78 + 0.34 * sin(vUEWorldPos.y * 0.85 + nMid * 2.8);
        vec3 cliffCol = uUERockCol * strata * (0.85 + 0.3 * nMid);
        diffuseColor.rgb = mix(diffuseColor.rgb, cliffCol, rockMask * 0.88);
        // Height + flatness snow accumulation
        float snowMask = smoothstep(uUESnowH - 5.0, uUESnowH + 7.0, vUEWorldPos.y + nBig * 8.0)
                       * smoothstep(0.45, 0.78, ueN.y);
        diffuseColor.rgb = mix(diffuseColor.rgb, uUESnowCol, snowMask * 0.92);`);
  };
  mat.customProgramCacheKey = () => `ue-land-${rockCol.getHexString()}-${snowHeight}-${slopeStart}`;
  return mat;
}

// Soft contact-shadow AO decal under trees, rocks, cottages & cacti
let _aoTex = null;
export function createContactAO(radius = 2.0, opacity = 0.42) {
  if (!_aoTex) {
    _aoTex = makeCanvasTex(128, 128, (ctx) => {
      const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
      g.addColorStop(0, 'rgba(0,0,0,0.85)');
      g.addColorStop(0.55, 'rgba(0,0,0,0.32)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, 128, 128);
    }, 1, 1, false);
  }
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(radius * 2, radius * 2).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: _aoTex, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 })
  );
  return m;
}

// Cinematic volumetric sun glare sprite anchored along sun vector
export function createSunGlareSprite(colorHex = 0xfff3d1) {
  const tex = makeCanvasTex(256, 256, (ctx) => {
    const g = ctx.createRadialGradient(128, 128, 4, 128, 128, 124);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.18, 'rgba(255,244,210,0.72)');
    g.addColorStop(0.45, 'rgba(255,212,150,0.22)');
    g.addColorStop(1, 'rgba(255,180,100,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, 256, 256);
  }, 1, 1, true);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({
    map: tex, color: colorHex, transparent: true, opacity: 0.72,
    blending: THREE.AdditiveBlending, depthWrite: false, fog: false
  }));
  sp.scale.setScalar(220);
  sp.frustumCulled = false;
  return sp;
}

// =========================================================================
// VERIFIED ZERO-404 TEXTURE BANK (NO backgrounddetailed6.jpg!)
// =========================================================================
export function createTextureBank(maxAniso = 8) {
  const loader = new THREE.TextureLoader();
  loader.setCrossOrigin('anonymous');
  const loadGit = (rel, rx, ry, srgb) => {
    const t = loader.load(TEX_BASE + rel, (l) => {
      l.wrapS = l.wrapT = THREE.RepeatWrapping;
      l.repeat.set(rx, ry); l.anisotropy = maxAniso;
      if (srgb) l.colorSpace = THREE.SRGBColorSpace;
      l.needsUpdate = true;
    });
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(rx, ry); t.anisotropy = maxAniso;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };

  // High-detail procedural gravel/earth albedo + matching Sobel normal map (replaces 404 file!)
  const detailAlbedo = makeCanvasTex(512, 512, (ctx, w, h) => {
    ctx.fillStyle = '#8d8478'; ctx.fillRect(0, 0, w, h);
    const rng = mulberry32(1337);
    for (let i = 0; i < 16000; i++) {
      const v = 90 + Math.floor(rng() * 100), warm = Math.floor((rng() - 0.5) * 18);
      ctx.fillStyle = `rgba(${v + warm},${v},${v - Math.floor(warm * 0.7)},0.34)`;
      const s = 1 + rng() * 3.5; ctx.fillRect(rng() * w, rng() * h, s, s * (0.7 + rng() * 0.6));
    }
    for (let i = 0; i < 1100; i++) {
      const b = rng() > 0.5 ? 172 : 64;
      ctx.fillStyle = `rgba(${b + 6},${b},${b - 6},0.52)`;
      ctx.beginPath(); ctx.arc(rng() * w, rng() * h, 0.8 + rng() * 2.5, 0, TAU); ctx.fill();
    }
  }, 24, 24, true, maxAniso);

  const detailNormal = buildSobelNormalTex(256, (x, y) => (
    noise3D(x * 0.14, y * 0.14, 1.3) * 0.5 + noise3D(x * 0.38, y * 0.38, 4.7) * 0.3 + hash2(x, y) * 0.2
  ), 3.1, 24, 24, maxAniso);

  const snowNormal = buildSobelNormalTex(256, (x, y, sz) => {
    const ax = (x / sz) * TAU, ay = (y / sz) * TAU;
    return Math.sin(ax * 2 + Math.cos(ay) * 1.4) * 0.5 + Math.sin(ay * 5) * 0.22 + hash2(x, y) * 0.12;
  }, 2.4, 20, 20, maxAniso);

  const rockNormal = buildSobelNormalTex(256, (x, y) => (
    noise3D(x * 0.08, y * 0.08, 7.2) * 0.6 + noise3D(x * 0.28, y * 0.28, 2.1) * 0.3 + hash2(x, y) * 0.1
  ), 4.2, 8, 8, maxAniso);

  return {
    grass: loadGit('terrain/grasslight-big.jpg', 24, 24, true),
    detail: detailAlbedo,
    detailNorm: detailNormal,
    snowNorm: snowNormal,
    rockNorm: rockNormal,
    waterNorm: loadGit('waternormals.jpg', 28, 28, false),
    brick: loadGit('brick_diffuse.jpg', 4, 4, true),
    brickBump: loadGit('brick_bump.jpg', 4, 4, false),
    cobble: loadGit('brick_diffuse.jpg', 3, 44, true),
    cobbleBump: loadGit('brick_bump.jpg', 3, 44, false),
    earth: loadGit('planets/earth_atmos_2048.jpg', 1, 1, true),
    moon: loadGit('planets/moon_1024.jpg', 1, 1, true),
    boardwalkDiff: makeCanvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = '#a08463'; ctx.fillRect(0, 0, w, h);
      const planks = 12, ph = h / planks, rng = mulberry32(42);
      for (let i = 0; i < planks; i++) {
        ctx.fillStyle = `rgb(${148 + Math.floor((rng() - 0.5) * 28)},${120 + Math.floor((rng() - 0.5) * 22)},${88 + Math.floor((rng() - 0.5) * 18)})`;
        ctx.fillRect(0, i * ph + 2, w, ph - 4);
        for (let g = 0; g < 26; g++) { ctx.fillStyle = g % 2 ? 'rgba(65,45,28,0.16)' : 'rgba(220,198,165,0.14)'; ctx.fillRect(0, i * ph + 3 + rng() * (ph - 6), w, 1.5); }
        ctx.fillStyle = 'rgba(32,22,12,0.72)'; ctx.fillRect(0, i * ph, w, 2.5);
      }
      for (let s = 0; s < 2200; s++) { ctx.fillStyle = 'rgba(242,224,186,0.22)'; ctx.fillRect(rng() * w, rng() * h, 2, 2); }
    }, 1, 22, true, maxAniso),
    boardwalkNorm: buildSobelNormalTex(256, (x, y, sz) => {
      const plank = (y % Math.floor(sz / 12)) < 2 ? -0.9 : 0.3;
      return plank + Math.sin(x * 0.1 + y * 0.02) * 0.15 + hash2(x, y) * 0.08;
    }, 3.4, 1, 22, maxAniso),
    autumnPath: makeCanvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = '#5a432f'; ctx.fillRect(0, 0, w, h);
      const rng = mulberry32(303), cols = ['#c2410c', '#ea580c', '#dc2626', '#d97706', '#eab308', '#9a3412'];
      for (let i = 0; i < 6000; i++) { ctx.fillStyle = i % 2 ? 'rgba(72,54,36,0.45)' : 'rgba(110,86,60,0.38)'; ctx.fillRect(rng() * w, rng() * h, 3, 2); }
      for (let i = 0; i < 2000; i++) { ctx.save(); ctx.translate(rng() * w, rng() * h); ctx.rotate(rng() * TAU); ctx.fillStyle = cols[Math.floor(rng() * cols.length)]; ctx.beginPath(); ctx.ellipse(0, 0, 3 + rng() * 6, 2 + rng() * 3.5, 0, 0, TAU); ctx.fill(); ctx.restore(); }
    }, 1, 26, true, maxAniso),
    crackedEarth: makeCanvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = '#b45a34'; ctx.fillRect(0, 0, w, h);
      const rng = mulberry32(404);
      for (let i = 0; i < 3500; i++) { const d = Math.floor((rng() - 0.5) * 45); ctx.fillStyle = `rgba(${182 + d},${96 + Math.floor(d * 0.6)},${54 + Math.floor(d * 0.4)},0.38)`; ctx.fillRect(rng() * w, rng() * h, 5, 3); }
      ctx.strokeStyle = 'rgba(72,30,16,0.5)'; ctx.lineWidth = 2;
      for (let i = 0; i < 140; i++) { let x = rng() * w, y = rng() * h; ctx.beginPath(); ctx.moveTo(x, y); for (let s = 0; s < 4; s++) { x += (rng() - 0.5) * 48; y += (rng() - 0.5) * 48; ctx.lineTo(x, y); } ctx.stroke(); }
    }, 14, 14, true, maxAniso),
    sandstoneStrata: makeCanvasTex(512, 512, (ctx, w, h) => {
      const bands = ['#a94426', '#c55b33', '#8c3521', '#d17843', '#7d2f1e', '#b8512e', '#d68a52', '#9c3e24'];
      for (let y = 0; y < h; y++) { const idx = Math.floor((y / h) * 26 + Math.sin(y * 0.09) * 1.3); ctx.fillStyle = bands[((idx % bands.length) + bands.length) % bands.length]; ctx.fillRect(0, y, w, 1); }
    }, 6, 3, true, maxAniso),
    halfTimber: makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#efe5d1'; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#4e331f'; ctx.fillRect(0, 0, w, 16); ctx.fillRect(0, h - 16, w, 16); ctx.fillRect(0, h / 2 - 8, w, 16);
      ctx.fillRect(0, 0, 14, h); ctx.fillRect(w - 14, 0, 14, h); ctx.fillRect(w / 2 - 7, 0, 14, h);
      ctx.strokeStyle = '#4e331f'; ctx.lineWidth = 11;
      ctx.beginPath(); ctx.moveTo(8, h / 2); ctx.lineTo(w / 2, 8); ctx.lineTo(w - 8, h / 2); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(8, h - 8); ctx.lineTo(w / 2, h / 2); ctx.lineTo(w - 8, h - 8); ctx.stroke();
    }, 1, 1, true, maxAniso),
    roofTile: makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#8b3722'; ctx.fillRect(0, 0, w, h);
      const rows = 10, cols = 8, rh = h / rows, cw = w / cols, rng = mulberry32(607);
      for (let r = 0; r < rows; r++) for (let c = -1; c <= cols; c++) {
        const x = c * cw + (r % 2) * cw * 0.5, y = r * rh;
        ctx.fillStyle = `rgb(${156 + Math.floor((rng() - 0.5) * 32)},${64 + Math.floor((rng() - 0.5) * 18)},${42 + Math.floor((rng() - 0.5) * 14)})`;
        ctx.fillRect(x + 1, y + 1, cw - 2, rh - 2); ctx.fillStyle = 'rgba(30,10,6,0.38)'; ctx.fillRect(x, y + rh - 3, cw, 3);
      }
    }, 3, 2, true, maxAniso),
    asphaltCity: makeCanvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = '#252932'; ctx.fillRect(0, 0, w, h);
      const rng = mulberry32(707);
      for (let i = 0; i < 8000; i++) { const g = 28 + Math.floor(rng() * 34); ctx.fillStyle = `rgb(${g},${g + 2},${g + 6})`; ctx.fillRect(rng() * w, rng() * h, 2, 2); }
      ctx.fillStyle = '#d1d5db'; ctx.fillRect(14, 0, 8, h); ctx.fillRect(w - 22, 0, 8, h);
      ctx.fillStyle = '#fbbf24'; ctx.fillRect(w / 2 - 5, 24, 10, 110); ctx.fillRect(w / 2 - 5, 280, 10, 110);
    }, 1, 16, true, maxAniso),
    glassTower: makeCanvasTex(256, 512, (ctx, w, h) => {
      ctx.fillStyle = '#182436'; ctx.fillRect(0, 0, w, h);
      const rng = mulberry32(709), cw = w / 8, rh = h / 24;
      for (let r = 0; r < 24; r++) for (let c = 0; c < 8; c++) {
        const l = rng(); ctx.fillStyle = l > 0.78 ? '#ffd699' : (l > 0.62 ? '#c88c68' : `rgb(${28 + Math.floor(rng() * 24)},${46 + Math.floor(rng() * 30)},${72 + Math.floor(rng() * 36)})`);
        ctx.fillRect(c * cw + 3, r * rh + 3, cw - 6, rh - 6);
      }
    }, 1, 1, true, maxAniso),
    glassTowerEmit: makeCanvasTex(256, 512, (ctx, w, h) => {
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
      const rng = mulberry32(709), cw = w / 8, rh = h / 24;
      for (let r = 0; r < 24; r++) for (let c = 0; c < 8; c++) {
        const l = rng(); if (l > 0.78) { ctx.fillStyle = '#ffb85c'; ctx.fillRect(c * cw + 3, r * rh + 3, cw - 6, rh - 6); }
      }
    }, 1, 1, true, maxAniso),
    cyberRoad: makeCanvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = '#0c101b'; ctx.fillRect(0, 0, w, h);
      const rng = mulberry32(808);
      for (let i = 0; i < 6500; i++) { const g = 10 + Math.floor(rng() * 26); ctx.fillStyle = `rgb(${g},${g + 4},${g + 16})`; ctx.fillRect(rng() * w, rng() * h, 2, 3); }
      ctx.fillStyle = '#00f0ff'; ctx.fillRect(10, 0, 10, h); ctx.fillStyle = '#ff2bd6'; ctx.fillRect(w - 20, 0, 10, h);
      ctx.fillStyle = 'rgba(0,240,255,0.65)'; ctx.fillRect(w / 2 - 4, 20, 8, 90); ctx.fillRect(w / 2 - 4, 276, 8, 90);
    }, 1, 14, true, maxAniso),
    cyberRoadRough: makeCanvasTex(256, 256, (ctx, w, h) => {
      ctx.fillStyle = '#707070'; ctx.fillRect(0, 0, w, h);
      const rng = mulberry32(809);
      for (let i = 0; i < 36; i++) { const g = ctx.createRadialGradient(rng() * w, rng() * h, 4, rng() * w, rng() * h, 26 + rng() * 32); g.addColorStop(0, 'rgba(10,10,10,0.94)'); g.addColorStop(1, 'rgba(110,110,110,0)'); ctx.fillStyle = g; ctx.fillRect(0, 0, w, h); }
    }, 2, 16, false, maxAniso),
    cyberTowerEmit: makeCanvasTex(256, 512, (ctx, w, h) => {
      ctx.fillStyle = '#04050c'; ctx.fillRect(0, 0, w, h);
      const rng = mulberry32(810), cw = w / 8, rh = h / 32, neons = ['#00f0ff', '#ff2bd6', '#a855f7', '#38bdf8', '#f59e0b'];
      for (let r = 0; r < 32; r++) {
        if (r % 8 === 0) { ctx.fillStyle = neons[Math.floor(rng() * neons.length)]; ctx.fillRect(0, r * rh, w, 4); continue; }
        for (let c = 0; c < 8; c++) if (rng() > 0.72) { ctx.fillStyle = neons[Math.floor(rng() * neons.length)]; ctx.fillRect(c * cw + 3, r * rh + 3, cw - 6, rh - 6); }
      }
    }, 1, 1, true, maxAniso),
    nebulaSky: makeCanvasTex(1024, 512, (ctx, w, h) => {
      const bg = ctx.createLinearGradient(0, 0, 0, h); bg.addColorStop(0, '#02040d'); bg.addColorStop(0.5, '#090e26'); bg.addColorStop(1, '#030510'); ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
      const rng = mulberry32(909);
      [[220, 180, 260, 'rgba(56,189,248,0.22)'], [560, 240, 320, 'rgba(168,85,247,0.24)'], [780, 170, 240, 'rgba(236,72,153,0.20)']].forEach(([x, y, r, col]) => {
        const g = ctx.createRadialGradient(x, y, 8, x, y, r); g.addColorStop(0, col); g.addColorStop(1, 'rgba(0,0,0,0)'); ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
      });
      for (let i = 0; i < 1800; i++) { ctx.fillStyle = `rgba(255,255,255,${0.4 + rng() * 0.6})`; ctx.fillRect(rng() * w, rng() * h, rng() > 0.92 ? 2.2 : 1.1, rng() > 0.92 ? 2.2 : 1.1); }
    }, 1, 1, true, maxAniso),
    energyBridge: makeCanvasTex(256, 512, (ctx, w, h) => {
      ctx.fillStyle = 'rgba(6,28,56,0.52)'; ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = 'rgba(56,189,248,0.92)'; ctx.lineWidth = 4; ctx.strokeRect(4, 0, w - 8, h);
      ctx.strokeStyle = 'rgba(125,211,252,0.35)'; ctx.lineWidth = 2;
      for (let y = 0; y < h; y += 32) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
      ctx.strokeStyle = 'rgba(56,189,248,0.95)'; ctx.lineWidth = 7;
      for (let y = 64; y < h; y += 128) { ctx.beginPath(); ctx.moveTo(w * 0.22, y + 36); ctx.lineTo(w * 0.5, y); ctx.lineTo(w * 0.78, y + 36); ctx.stroke(); }
    }, 1, 18, true, maxAniso),
    ancientStone: makeCanvasTex(512, 512, (ctx, w, h) => {
      ctx.fillStyle = '#9aa09a'; ctx.fillRect(0, 0, w, h);
      const rng = mulberry32(1010), cw = w / 4, rh = h / 8;
      for (let r = 0; r < 8; r++) for (let c = -1; c <= 4; c++) {
        const g = 135 + Math.floor((rng() - 0.5) * 42);
        ctx.fillStyle = `rgb(${g},${g + 3},${g - 2})`; ctx.fillRect(c * cw + (r % 2) * cw * 0.5 + 3, r * rh + 3, cw - 6, rh - 6);
      }
    }, 1, 18, true, maxAniso),
    waterfall: makeCanvasTex(128, 256, (ctx, w, h) => {
      const g = ctx.createLinearGradient(0, 0, w, 0);
      g.addColorStop(0, 'rgba(186,230,253,0.18)'); g.addColorStop(0.5, 'rgba(240,249,255,0.92)'); g.addColorStop(1, 'rgba(186,230,253,0.18)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
      const rng = mulberry32(1011);
      for (let i = 0; i < 120; i++) { ctx.fillStyle = `rgba(255,255,255,${0.25 + rng() * 0.55})`; ctx.fillRect(rng() * w, rng() * h, 2 + rng() * 4, 24 + rng() * 64); }
    }, 1, 3, true, maxAniso),
    cloudPuff: makeCanvasTex(256, 256, (ctx) => {
      [[128, 128, 86], [86, 140, 62], [170, 140, 64], [110, 96, 56], [156, 102, 50]].forEach(([x, y, r]) => {
        const g = ctx.createRadialGradient(x, y - 10, 8, x, y, r);
        g.addColorStop(0, 'rgba(255,255,255,0.92)'); g.addColorStop(0.55, 'rgba(241,248,255,0.58)'); g.addColorStop(1, 'rgba(220,238,255,0)');
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
      });
    }, 1, 1, true, maxAniso),
    leafSprite: makeCanvasTex(64, 64, (ctx) => {
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.moveTo(32, 6); ctx.quadraticCurveTo(58, 26, 32, 58); ctx.quadraticCurveTo(6, 26, 32, 6); ctx.fill();
    }, 1, 1, false, maxAniso),
    softDot: makeCanvasTex(64, 64, (ctx) => {
      const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
      g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.45, 'rgba(255,255,255,0.55)'); g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, 64, 64);
    }, 1, 1, false, maxAniso),
    cyberSigns: [['NEO-9', 'ORBITAL RUN', '#00f0ff', '#ff2bd6'], ['CYBER', 'SECTOR 08', '#ff2bd6', '#38bdf8'], ['APEX', 'SYNC 120HZ', '#a855f7', '#00f0ff'], ['PULSE', 'DOMYOS XR', '#fbbf24', '#ff2bd6']].map(
      ([t, s, c1, c2]) => makeCanvasTex(256, 128, (ctx, w, h) => {
        ctx.fillStyle = 'rgba(6,8,18,0.88)'; ctx.fillRect(0, 0, w, h);
        ctx.strokeStyle = c1; ctx.lineWidth = 8; ctx.strokeRect(6, 6, w - 12, h - 12);
        ctx.fillStyle = c1; ctx.font = 'bold 46px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(t, w / 2, h * 0.44);
        ctx.fillStyle = c2; ctx.font = 'bold 20px ui-monospace, monospace'; ctx.fillText(s, w / 2, h * 0.78);
      }, 1, 1, true, maxAniso)
    )
  };
}