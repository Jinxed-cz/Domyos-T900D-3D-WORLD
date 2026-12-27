import * as THREE from 'three';
import {
  TAU, CHUNK_LEN, CHUNK_COUNT, TRACK_HALF_W,
  clamp, lerp, smoothstepJS, noise3D, periodicFbmZ, periodicRidgedZ, mulberry32,
  worldElevation, trailOffsetX, applyUELandscapeShader, createContactAO, makeCanvasTex
} from './ue-engine.js';

export const WORLD_DEFS = [
  { id: 0, name: '1. Tropical Beach', icon: '🏝', sound: 'ocean' },
  { id: 1, name: '2. Alpine Mountains', icon: '🏔', sound: 'alpine' },
  { id: 2, name: '3. Autumn Forest', icon: '🍂', sound: 'autumn' },
  { id: 3, name: '4. Red Canyon', icon: '🏜', sound: 'desert' },
  { id: 4, name: '5. Arctic Aurora', icon: '🌌', sound: 'arctic' },
  { id: 5, name: '6. Countryside Village', icon: '🏡', sound: 'alpine' },
  { id: 6, name: '7. Sunset Metropolis', icon: '🌆', sound: 'city' },
  { id: 7, name: '8. Neon Cyberpunk', icon: '🌃', sound: 'cyber' },
  { id: 8, name: '9. Deep Space Orbital', icon: '🚀', sound: 'space' },
  { id: 9, name: '10. Floating Sky Islands', icon: '☁️', sound: 'alpine' }
];

// --- Organic geometry builders (NO primitive cones/boxes for nature) ---
function noiseBoulderGeo(radius, detail = 1, seed = 1, flattenY = 0.72) {
  const geo = new THREE.DodecahedronGeometry(radius, detail);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const n = 0.78 + 0.36 * (noise3D(x * 1.4 + seed, y * 1.4 - seed, z * 1.4 + seed * 0.5) * 0.5 + 0.5);
    pos.setXYZ(i, x * n, Math.max(-radius * 0.42, y * n * flattenY), z * n);
  }
  geo.computeVertexNormals();
  return geo;
}

function foliageGeo(radius, detail, seed, stretchY, darkHex, brightHex) {
  const geo = new THREE.IcosahedronGeometry(radius, detail);
  const pos = geo.attributes.position, cols = new Float32Array(pos.count * 3);
  const cA = new THREE.Color(darkHex), cB = new THREE.Color(brightHex), tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const n = 0.76 + 0.42 * (noise3D(x * 1.6 + seed, y * 1.8 + seed * 0.7, z * 1.6 - seed) * 0.5 + 0.5);
    pos.setXYZ(i, x * n, y * n * stretchY, z * n);
    tmp.copy(cA).lerp(cB, clamp((y / radius) * 0.5 + 0.5, 0, 1));
    cols[i * 3] = tmp.r; cols[i * 3 + 1] = tmp.g; cols[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  geo.computeVertexNormals();
  return geo;
}

function taperedTubeGeo(pts, rBase, rTip, tSeg = 10, rSeg = 7, ribbed = false) {
  const curve = new THREE.CatmullRomCurve3(pts);
  const geo = new THREE.TubeGeometry(curve, tSeg, 1, rSeg, false), pos = geo.attributes.position;
  for (let i = 0; i <= tSeg; i++) {
    const t = i / tSeg, c = curve.getPointAt(t), r = lerp(rBase, rTip, t);
    for (let j = 0; j <= rSeg; j++) {
      const idx = i * (rSeg + 1) + j;
      const dx = pos.getX(idx) - c.x, dy = pos.getY(idx) - c.y, dz = pos.getZ(idx) - c.z;
      const len = Math.hypot(dx, dy, dz) || 1;
      const rm = ribbed ? r * (0.86 + 0.14 * Math.cos((j / rSeg) * TAU * Math.max(8, rSeg))) : r;
      pos.setXYZ(idx, c.x + (dx / len) * rm, c.y + (dy / len) * rm, c.z + (dz / len) * rm);
    }
  }
  geo.computeVertexNormals();
  return geo;
}

function pineBoughGeo(radius, seed, isSnowy = false) {
  const geo = new THREE.IcosahedronGeometry(radius, 2), pos = geo.attributes.position, cols = new Float32Array(pos.count * 3);
  const dP = new THREE.Color(isSnowy ? '#162c29' : '#1b3d24'), mP = new THREE.Color(isSnowy ? '#22453c' : '#2c5a34');
  const sC = new THREE.Color('#ebf5ff'), tmp = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const lobe = 0.72 + 0.36 * Math.abs(Math.sin(Math.atan2(z, x) * 4.5 + seed)) + 0.18 * noise3D(x + seed, y, z - seed);
    const dR = Math.hypot(x, z) / radius;
    x *= lobe; z *= lobe; y = y * 0.34 - dR * radius * 0.24;
    pos.setXYZ(i, x, y, z);
    tmp.copy(dP).lerp(mP, clamp(y / radius + 0.55, 0, 1));
    if (isSnowy) tmp.lerp(sC, smoothstepJS(0.28, 0.78, clamp(y / (radius * 0.32) * 0.65 + 0.32 + noise3D(x * 1.4, y, z * 1.4) * 0.25, 0, 1)));
    cols[i * 3] = tmp.r; cols[i * 3 + 1] = tmp.g; cols[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  geo.computeVertexNormals();
  return geo;
}

function makePine(rng, barkMat, boughMat, isSnowy = false) {
  const g = new THREE.Group(), h = 7.2 + rng() * 5.2, sx = (rng() - 0.5) * 0.45, sz = (rng() - 0.5) * 0.45;
  const trunk = new THREE.Mesh(taperedTubeGeo([new THREE.Vector3(0, -0.4, 0), new THREE.Vector3(sx * 0.5, h * 0.48, sz * 0.5), new THREE.Vector3(sx, h * 0.96, sz)], 0.28 + rng() * 0.1, 0.06, 7, 6), barkMat);
  trunk.castShadow = true; trunk.receiveShadow = true; g.add(trunk);
  for (let t = 0; t < 5; t++) {
    const f = t / 4, b = new THREE.Mesh(pineBoughGeo((2.6 - f * 1.55) * (0.9 + rng() * 0.25), rng() * 20, isSnowy), boughMat);
    b.position.set(sx * f + (rng() - 0.5) * 0.18, h * (0.28 + f * 0.68), sz * f + (rng() - 0.5) * 0.18);
    b.rotation.y = rng() * TAU; b.castShadow = true; b.receiveShadow = true; g.add(b);
  }
  const ao = createContactAO(2.2, 0.36); ao.position.y = 0.05; g.add(ao);
  return g;
}

function makeBroadleaf(rng, barkMat, leafSets) {
  const g = new THREE.Group(), h = 4.6 + rng() * 3.0, bx = (rng() - 0.5) * 0.9, bz = (rng() - 0.5) * 0.9;
  const top = new THREE.Vector3(bx, h, bz);
  const trunk = new THREE.Mesh(taperedTubeGeo([new THREE.Vector3(0, -0.35, 0), new THREE.Vector3(bx * 0.35, h * 0.45, bz * 0.35), top], 0.36 + rng() * 0.12, 0.15, 8, 7), barkMat);
  trunk.castShadow = true; trunk.receiveShadow = true; g.add(trunk);
  const set = leafSets[Math.floor(rng() * leafSets.length)];
  const nL = 3 + Math.floor(rng() * 2);
  for (let i = 0; i < nL; i++) {
    const ang = (i / nL) * TAU + (rng() - 0.5) * 0.6, r = 1.6 + rng() * 1.5;
    const end = new THREE.Vector3(top.x + Math.cos(ang) * r, top.y + 1.2 + rng() * 1.5, top.z + Math.sin(ang) * r);
    const limb = new THREE.Mesh(taperedTubeGeo([new THREE.Vector3(top.x, top.y - 0.6, top.z), end], 0.15, 0.05, 4, 5), barkMat);
    limb.castShadow = true; g.add(limb);
    const puff = new THREE.Mesh(set.geos[i % set.geos.length], set.mat);
    puff.position.copy(end); const s = 0.85 + rng() * 0.5; puff.scale.set(s * 1.15, s * 0.88, s * 1.15);
    puff.rotation.y = rng() * TAU; puff.castShadow = true; puff.receiveShadow = true; g.add(puff);
  }
  const crown = new THREE.Mesh(set.geos[0], set.mat); crown.position.set(top.x, top.y + 2.35, top.z);
  const cs = 1.2 + rng() * 0.4; crown.scale.set(cs * 1.2, cs * 0.86, cs * 1.2); crown.castShadow = true; g.add(crown);
  const ao = createContactAO(2.4, 0.34); ao.position.y = 0.05; g.add(ao);
  return g;
}

function makePalm(rng, trunkMat, frondMat, cocoMat) {
  const g = new THREE.Group(), h = 6.5 + rng() * 3.8, lx = (rng() - 0.5) * 2.8 + 1.1, lz = (rng() - 0.5) * 1.6;
  const trunk = new THREE.Mesh(taperedTubeGeo([new THREE.Vector3(0, -0.3, 0), new THREE.Vector3(lx * 0.25, h * 0.3, lz * 0.25), new THREE.Vector3(lx * 0.65, h * 0.68, lz * 0.65), new THREE.Vector3(lx, h, lz)], 0.32, 0.14, 11, 7), trunkMat);
  trunk.castShadow = true; trunk.receiveShadow = true; g.add(trunk);
  if (!makePalm._fg) {
    const fg = new THREE.PlaneGeometry(1.05, 3.6, 4, 10); fg.translate(0, 1.8, 0);
    const p = fg.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), t = y / 3.6;
      const nx = x * Math.sin(clamp(t, 0.04, 1) * Math.PI * 0.95) * (1 - t * 0.35) * (Math.abs(x) > 0.23 ? 0.8 + 0.2 * Math.sin(t * 28) : 1);
      p.setXYZ(i, nx, Math.sin(t * Math.PI * 0.78) * 0.95 - t * t * 1.55 - Math.abs(nx) * 0.28, y * 0.92);
    }
    fg.computeVertexNormals(); makePalm._fg = fg; makePalm._cg = new THREE.DodecahedronGeometry(0.14, 1);
  }
  const crown = new THREE.Group(); crown.position.set(lx, h, lz);
  for (let i = 0; i < 10; i++) {
    const f = new THREE.Mesh(makePalm._fg, frondMat); f.rotation.y = (i / 10) * TAU + (rng() - 0.5) * 0.25;
    f.rotation.x = -0.22 - rng() * 0.45 + (i % 2 ? 0.18 : -0.22); f.castShadow = true; crown.add(f);
  }
  for (let c = 0; c < 4; c++) { const co = new THREE.Mesh(makePalm._cg, cocoMat); co.position.set(Math.cos(c * 1.57) * 0.2, -0.22, Math.sin(c * 1.57) * 0.2); crown.add(co); }
  g.add(crown); g.userData = { crown, phase: rng() * TAU }; return g;
}

function makeSaguaro(rng, mat) {
  const g = new THREE.Group(), h = 4.2 + rng() * 3.4;
  const body = new THREE.Mesh(taperedTubeGeo([new THREE.Vector3(0, -0.3, 0), new THREE.Vector3(0, h, 0)], 0.34, 0.28, 10, 12, true), mat);
  body.castShadow = true; body.receiveShadow = true; g.add(body);
  const cap = new THREE.Mesh(new THREE.SphereGeometry(0.275, 10, 8), mat); cap.position.y = h; g.add(cap);
  for (let a = 0; a < 1 + Math.floor(rng() * 3); a++) {
    const ang = a * 2.1 + rng() * 0.9, ay = h * (0.34 + rng() * 0.3), r = 1.0 + rng() * 0.6, dx = Math.cos(ang), dz = Math.sin(ang);
    const end = new THREE.Vector3(dx * r, ay + 1.2 + rng() * 1.2, dz * r);
    const arm = new THREE.Mesh(taperedTubeGeo([new THREE.Vector3(0, ay, 0), new THREE.Vector3(dx * r * 0.8, ay - 0.1, dz * r * 0.8), new THREE.Vector3(dx * r, ay + 0.35, dz * r), end], 0.22, 0.19, 9, 10, true), mat);
    arm.castShadow = true; g.add(arm);
    const ac = new THREE.Mesh(new THREE.SphereGeometry(0.185, 8, 6), mat); ac.position.copy(end); g.add(ac);
  }
  const ao = createContactAO(1.1, 0.35); ao.position.y = 0.05; g.add(ao);
  return g;
}

function trackRibbon(idx, width, segZ = 84, yOff = 0.03) {
  const geo = new THREE.PlaneGeometry(width, CHUNK_LEN, 4, segZ).rotateX(-Math.PI / 2);
  geo.translate(0, 0, -CHUNK_LEN * 0.5);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) p.setXYZ(i, p.getX(i) + trailOffsetX(idx, p.getZ(i)), worldElevation(idx, p.getZ(i)) + yOff, p.getZ(i));
  geo.computeVertexNormals(); return geo;
}

function terrainChunk(idx, width, segX, segZ, fn) {
  const geo = new THREE.PlaneGeometry(width, CHUNK_LEN, segX, segZ).rotateX(-Math.PI / 2);
  geo.translate(0, 0, -CHUNK_LEN * 0.5);
  const p = geo.attributes.position, cols = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), lz = p.getZ(i);
    const res = fn(x, lz, x - trailOffsetX(idx, lz), worldElevation(idx, lz));
    p.setY(i, res.y); cols[i * 3] = res.r; cols[i * 3 + 1] = res.g; cols[i * 3 + 2] = res.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  geo.computeVertexNormals(); return geo;
}

function addParticles(worldGroup, dynamicUpdates, playerRig, count, ax, ay, az, size, color, map, opacity, driftX, fallMul, additive = false) {
  const geo = new THREE.BufferGeometry(), pos = new Float32Array(count * 3), vel = new Float32Array(count * 3), col = new Float32Array(count * 3);
  const rng = mulberry32(7711), isArr = Array.isArray(color), tmp = new THREE.Color();
  for (let i = 0; i < count; i++) {
    pos[i * 3] = (rng() - 0.5) * ax; pos[i * 3 + 1] = rng() * ay; pos[i * 3 + 2] = -rng() * az + 12;
    vel[i * 3] = (rng() - 0.5) * 0.9; vel[i * 3 + 1] = -(0.6 + rng() * 1.4); vel[i * 3 + 2] = (rng() - 0.5) * 0.8;
    tmp.setHex(isArr ? color[Math.floor(rng() * color.length)] : color);
    col[i * 3] = tmp.r; col[i * 3 + 1] = tmp.g; col[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const pts = new THREE.Points(geo, new THREE.PointsMaterial({ size, map, vertexColors: true, transparent: true, opacity, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending }));
  pts.frustumCulled = false; worldGroup.add(pts);
  dynamicUpdates.push((dt, t) => {
    const bz = playerRig.position.z, by = playerRig.position.y;
    for (let i = 0; i < pos.length; i += 3) {
      pos[i] += (vel[i] + Math.sin(t * 1.3 + i * 0.07) * driftX) * dt;
      pos[i + 1] += vel[i + 1] * fallMul * dt; pos[i + 2] += vel[i + 2] * dt;
      if (pos[i + 1] < by - 2) pos[i + 1] = by + ay;
      if (pos[i + 2] > bz + 18) pos[i + 2] -= az;
      if (pos[i + 2] < bz - az + 18) pos[i + 2] += az;
    }
    pts.geometry.attributes.position.needsUpdate = true;
  });
}

// =========================================================================
// MAIN WORLD BUILDER (ALL 10 WORLDS — UE LANDSCAPE SHADER + PBR NORMALS)
// =========================================================================
export function buildWorld(idx, ctx) {
  const { scene, worldGroup, skyGroup, skyExtras, chunks, dynamicUpdates, TEX, renderer, hemiLight, sunLight, fillLight, sunGlare, configureSky, auroraUniforms, playerRig, getSpeedKmh } = ctx;
  sunGlare.visible = (idx !== 4 && idx !== 7 && idx !== 8);

  if (idx === 0) { // Tropical Beach
    renderer.toneMappingExposure = 0.96;
    configureSky({ turbidity: 3.4, rayleigh: 1.25, mieCoefficient: 0.005, mieDirectionalG: 0.82, elevation: 26, azimuth: 122 });
    scene.fog = new THREE.FogExp2(0xcae7f7, 0.0032);
    hemiLight.color.setHex(0xbfe8ff); hemiLight.groundColor.setHex(0xd4b68a); hemiLight.intensity = 0.95;
    sunLight.color.setHex(0xfff1d6); sunLight.intensity = 3.2; fillLight.color.setHex(0x7fd4e8); fillLight.intensity = 0.4;
    sunGlare.material.color.setHex(0xfff4d6);

    const boardMat = new THREE.MeshStandardMaterial({ map: TEX.boardwalkDiff, normalMap: TEX.boardwalkNorm, normalScale: new THREE.Vector2(1.1, 1.1), roughness: 0.84 });
    const sandMat = applyUELandscapeShader(new THREE.MeshStandardMaterial({ map: TEX.detail, normalMap: TEX.detailNorm, normalScale: new THREE.Vector2(0.7, 0.7), color: 0xf4deb3, vertexColors: true, roughness: 0.95 }), { rockColor: 0x6b635a, slopeStart: 0.62, slopeEnd: 0.84 });
    const woodMat = new THREE.MeshStandardMaterial({ map: TEX.brick, normalMap: TEX.rockNorm, color: 0x8b6c4e, roughness: 0.92 });
    const frondMat = new THREE.MeshStandardMaterial({ color: 0x3b8a2f, roughness: 0.54, side: THREE.DoubleSide });
    const cocoMat = new THREE.MeshStandardMaterial({ color: 0x5d3d1f, roughness: 0.85 });
    const rockMat = new THREE.MeshStandardMaterial({ map: TEX.detail, normalMap: TEX.rockNorm, color: 0x625f5c, roughness: 0.8 });
    const oceanMat = new THREE.MeshPhysicalMaterial({ color: 0x0596a8, normalMap: TEX.waterNorm, normalScale: new THREE.Vector2(1.2, 1.2), roughness: 0.08, metalness: 0.16, clearcoat: 1, clearcoatRoughness: 0.07, envMapIntensity: 1.45 });
    const foamMat = new THREE.MeshBasicMaterial({ color: 0xe6fbff, transparent: true, opacity: 0.5, depthWrite: false });
    const ocean = new THREE.Mesh(new THREE.PlaneGeometry(520, 640).rotateX(-Math.PI / 2), oceanMat);
    ocean.position.set(272, -1.25, 0); ocean.receiveShadow = true; worldGroup.add(ocean);
    const tGeo = terrainChunk(0, 140, 64, 52, (x, lz, dx, bY) => {
      const d = periodicFbmZ(x, lz, 0.055, 1, 4) * 1.9;
      let y = bY - 0.55, r = 0.94, g = 0.85, b = 0.66;
      if (dx < -3) { const t = clamp((-dx - 3) / 36, 0, 1); y = bY - 0.35 + t * t * 9.5 + d * (0.4 + t * 1.4); if (t > 0.25) { const gr = smoothstepJS(0.25, 0.58, t); r = lerp(r, 0.34, gr); g = lerp(g, 0.58, gr); b = lerp(b, 0.24, gr); } }
      else if (dx > 2.6) { const t = clamp((dx - 2.6) / 22, 0, 1); y = bY - 0.45 - t * 3.1 + d * 0.25; if (y < -0.5) { r = 0.68; g = 0.62; b = 0.48; } }
      return { y, r, g, b };
    });
    const bGeo = trackRibbon(0, TRACK_HALF_W * 2, 72, 0.02);
    const foamGeo = new THREE.PlaneGeometry(3.8, CHUNK_LEN, 2, 48).rotateX(-Math.PI / 2); foamGeo.translate(0, 0, -CHUNK_LEN * 0.5);
    for (let i = 0, fp = foamGeo.attributes.position; i < fp.count; i++) fp.setX(i, fp.getX(i) + 12.2 + Math.sin((fp.getZ(i) / CHUNK_LEN) * TAU * 3) * 1.4);
    const sway = [], rGs = [noiseBoulderGeo(1.6, 2, 11, 0.65), noiseBoulderGeo(2.5, 2, 23, 0.52)];
    for (let ci = 0; ci < CHUNK_COUNT; ci++) {
      const ch = new THREE.Group();
      const s = new THREE.Mesh(tGeo, sandMat); s.receiveShadow = true; ch.add(s);
      const b = new THREE.Mesh(bGeo, boardMat); b.receiveShadow = true; b.castShadow = true; ch.add(b);
      const fm = new THREE.Mesh(foamGeo, foamMat); fm.position.y = -1.16; ch.add(fm);
      const rng = mulberry32(1010 + ci * 13);
      for (let z = 0; z < CHUNK_LEN; z += 6) {
        const lz = -z, ey = worldElevation(0, lz);
        const pL = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.12, 1.35, 8), woodMat); pL.position.set(-TRACK_HALF_W - 0.08, ey + 0.3, lz); pL.castShadow = true; ch.add(pL);
        const rl = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 6.1, 6).rotateX(Math.PI / 2), woodMat); rl.position.set(-TRACK_HALF_W - 0.08, ey + 0.85, lz - 3); ch.add(rl);
      }
      for (let z = 3; z < CHUNK_LEN; z += 8.5) {
        const lz = -z - rng() * 2.5, ey = worldElevation(0, lz), lx = -5.2 - rng() * 14;
        const lp = makePalm(rng, woodMat, frondMat, cocoMat); lp.position.set(lx, ey + 0.15 + Math.max(0, (-lx - 3.5) * 0.18), lz); lp.rotation.y = rng() * TAU; ch.add(lp); sway.push(lp.userData);
        if (rng() > 0.35) { const rp = makePalm(rng, woodMat, frondMat, cocoMat); rp.position.set(4.6 + rng() * 4.2, ey - 0.65, lz - 3.5); ch.add(rp); sway.push(rp.userData); }
      }
      for (let i = 0; i < 14; i++) {
        const lz = -rng() * CHUNK_LEN, side = rng() > 0.35 ? 1 : -1, rk = new THREE.Mesh(rGs[i % 2], rockMat), rs = 0.6 + rng() * 1.2;
        rk.scale.set(rs * 1.2, rs * 0.75, rs); rk.position.set(side > 0 ? 7.8 + rng() * 9.5 : -4.4 - rng() * 11, worldElevation(0, lz) + (side > 0 ? -1.15 : 0.05), lz);
        rk.rotation.y = rng() * TAU; rk.castShadow = true; rk.receiveShadow = true; ch.add(rk);
      }
      ch.position.z = -ci * CHUNK_LEN; worldGroup.add(ch); chunks.push(ch);
    }
    addParticles(worldGroup, dynamicUpdates, playerRig, 180, 60, 14, 130, 0.22, 0xffffff, TEX.softDot, 0.35, 1.4, 0.12);
    dynamicUpdates.push((_, t) => {
      ocean.position.z = playerRig.position.z - 60;
      TEX.waterNorm.offset.set((t * 0.045) % 1, (t * 0.032) % 1);
      foamMat.opacity = 0.42 + Math.sin(t * 2.1) * 0.14;
      for (let i = 0; i < sway.length; i++) { sway[i].crown.rotation.z = Math.sin(t * 1.35 + sway[i].phase) * 0.055; }
    });
    return;
  }

  if (idx === 1) { // Alpine Mountains (UE Landscape slope rock + snow!)
    renderer.toneMappingExposure = 0.94;
    configureSky({ turbidity: 2.3, rayleigh: 1.55, mieCoefficient: 0.004, mieDirectionalG: 0.8, elevation: 22, azimuth: 145 });
    scene.fog = new THREE.FogExp2(0xc4daf0, 0.0036);
    hemiLight.color.setHex(0xbde0ff); hemiLight.groundColor.setHex(0x4f613b); hemiLight.intensity = 0.9;
    sunLight.color.setHex(0xfff0d4); sunLight.intensity = 3.1; fillLight.color.setHex(0x9bc4f2); fillLight.intensity = 0.45;
    sunGlare.material.color.setHex(0xfff4dd);

    const tMat = applyUELandscapeShader(new THREE.MeshStandardMaterial({ map: TEX.grass, normalMap: TEX.detailNorm, normalScale: new THREE.Vector2(0.85, 0.85), vertexColors: true, roughness: 0.94 }), { rockColor: 0x6c7178, snowColor: 0xf4f9ff, slopeStart: 0.58, slopeEnd: 0.80, snowHeight: 31.0 });
    const trailMat = new THREE.MeshStandardMaterial({ map: TEX.detail, normalMap: TEX.detailNorm, color: 0xb7a186, roughness: 0.95 });
    const barkMat = new THREE.MeshStandardMaterial({ map: TEX.brick, normalMap: TEX.rockNorm, color: 0x5c422c, roughness: 0.95 });
    const pineMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.84 });
    const rockMat = new THREE.MeshStandardMaterial({ map: TEX.detail, normalMap: TEX.rockNorm, color: 0x7b7e82, roughness: 0.88 });
    const tGeo = terrainChunk(1, 240, 88, 60, (x, lz, dx, bY) => {
      const adx = Math.abs(dx), h = periodicFbmZ(x, lz, 0.03, 1, 4) * 5.2, rdg = periodicRidgedZ(x, lz, 0.026, 1, 4);
      const t = clamp((adx - 3.2) / 98, 0, 1);
      const y = adx > 3.2 ? bY + h * Math.min(1, t * 2.5) + Math.pow(t, 1.9) * 86 * (0.45 + rdg * 0.95) : bY - 0.12;
      return { y, r: 0.44, g: 0.66, b: 0.28 };
    });
    const trGeo = trackRibbon(1, 4.6, 84, 0.03);
    const pRng = mulberry32(2020), pines = [0, 1, 2].map(() => makePine(pRng, barkMat, pineMat, false)), rG = noiseBoulderGeo(1.5, 2, 71, 0.72);
    for (let ci = 0; ci < CHUNK_COUNT; ci++) {
      const ch = new THREE.Group();
      const tr = new THREE.Mesh(tGeo, tMat); tr.receiveShadow = true; ch.add(tr);
      const tl = new THREE.Mesh(trGeo, trailMat); tl.receiveShadow = true; ch.add(tl);
      const rng = mulberry32(2200 + ci * 19);
      for (let z = 1; z < CHUNK_LEN; z += 5.2) for (const side of [-1, 1]) {
        const lz = -z - rng() * 3.2, tx = trailOffsetX(1, lz), d = 4.6 + rng() * 24, px = tx + side * d, bY = worldElevation(1, lz), t = clamp((d - 3.2) / 98, 0, 1);
        const py = bY + periodicFbmZ(px, lz, 0.03, 1, 4) * 5.2 * Math.min(1, t * 2.5) + Math.pow(t, 1.9) * 86 * (0.45 + periodicRidgedZ(px, lz, 0.026, 1, 4) * 0.95);
        if (py - bY < 26) { const p = pines[Math.floor(rng() * 3)].clone(), s = 0.75 + rng() * 0.7; p.scale.set(s, s, s); p.position.set(px, py - 0.3, lz); p.rotation.y = rng() * TAU; ch.add(p); }
      }
      for (let i = 0; i < 16; i++) {
        const lz = -rng() * CHUNK_LEN, rk = new THREE.Mesh(rG, rockMat), s = 0.5 + rng() * 1.1;
        rk.scale.set(s, s * 0.8, s); rk.position.set(trailOffsetX(1, lz) + (rng() > 0.5 ? 1 : -1) * (3.2 + rng() * 14), worldElevation(1, lz), lz); rk.castShadow = true; ch.add(rk);
      }
      for (let z = 12; z < CHUNK_LEN; z += 30) {
        const lz = -z, tx = trailOffsetX(1, lz), ey = worldElevation(1, lz), side = ((z / 30) % 2 === 0) ? 1 : -1;
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 2.3, 8), barkMat); post.position.set(tx + side * 2.85, ey + 1.05, lz); post.castShadow = true; ch.add(post);
        const bd = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.28, 0.08), new THREE.MeshStandardMaterial({ color: 0xfef3c7 })); bd.position.set(tx + side * 2.6, ey + 1.9, lz + 0.05); bd.castShadow = true; ch.add(bd);
      }
      ch.position.z = -ci * CHUNK_LEN; worldGroup.add(ch); chunks.push(ch);
    }
    addParticles(worldGroup, dynamicUpdates, playerRig, 160, 52, 12, 120, 0.16, 0xfff8dc, TEX.softDot, 0.45, 0.7, 0.18);
    return;
  }

  if (idx === 2) { // Autumn Forest
    renderer.toneMappingExposure = 0.96;
    configureSky({ turbidity: 6.8, rayleigh: 2.35, mieCoefficient: 0.007, mieDirectionalG: 0.86, elevation: 14, azimuth: 128 });
    scene.fog = new THREE.FogExp2(0xd8b490, 0.006);
    hemiLight.color.setHex(0xffd9a8); hemiLight.groundColor.setHex(0x614022); hemiLight.intensity = 0.88;
    sunLight.color.setHex(0xffc97a); sunLight.intensity = 3.2; fillLight.color.setHex(0xffb366); fillLight.intensity = 0.35;
    sunGlare.material.color.setHex(0xffd08a);

    const floorMat = applyUELandscapeShader(new THREE.MeshStandardMaterial({ map: TEX.grass, normalMap: TEX.detailNorm, vertexColors: true, roughness: 0.96 }), { rockColor: 0x62503e, slopeStart: 0.55, slopeEnd: 0.82 });
    const pathMat = new THREE.MeshStandardMaterial({ map: TEX.autumnPath, normalMap: TEX.detailNorm, roughness: 0.92 });
    const barkMat = new THREE.MeshStandardMaterial({ map: TEX.brick, normalMap: TEX.rockNorm, color: 0x4f3828, roughness: 0.95 });
    const leafSets = [['#7c2d12', '#fb923c'], ['#7f1d1d', '#ef4444'], ['#854d0e', '#facc15'], ['#9a3412', '#f59e0b']].map(([d, b]) => ({
      mat: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78 }),
      geos: [foliageGeo(1.75, 2, Math.random() * 50, 0.85, d, b), foliageGeo(1.45, 2, Math.random() * 50 + 10, 0.92, d, b)]
    }));
    const tGeo = terrainChunk(2, 140, 62, 54, (x, lz, dx, bY) => {
      const adx = Math.abs(dx), h = periodicFbmZ(x, lz, 0.045, 1, 4) * 3.4;
      const y = adx > 2.6 ? bY + Math.pow(clamp((adx - 2.6) / 36, 0, 1), 2) * 10.5 + h * Math.min(1, clamp((adx - 2.6) / 36, 0, 1) * 2.2) : bY - 0.08;
      const p = periodicFbmZ(x * 1.4, lz, 0.09, 2, 2) * 0.5 + 0.5;
      return { y, r: lerp(0.58, 0.78, p), g: lerp(0.36, 0.42, p), b: lerp(0.16, 0.14, p) };
    });
    const pGeo = trackRibbon(2, 4.4, 84, 0.03), pRng = mulberry32(3030), trees = [0, 1, 2, 3].map(() => makeBroadleaf(pRng, barkMat, leafSets));
    const beamMat = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, vertexShader: `varying vec2 vUv; void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`, fragmentShader: `varying vec2 vUv; void main(){gl_FragColor=vec4(1.0,0.84,0.48,pow(sin(vUv.x*3.14159),2.2)*smoothstep(0.0,0.25,vUv.y)*(1.0-smoothstep(0.55,1.0,vUv.y))*0.18);}` });
    for (let ci = 0; ci < CHUNK_COUNT; ci++) {
      const ch = new THREE.Group();
      const tr = new THREE.Mesh(tGeo, floorMat); tr.receiveShadow = true; ch.add(tr);
      const pt = new THREE.Mesh(pGeo, pathMat); pt.receiveShadow = true; ch.add(pt);
      const rng = mulberry32(3300 + ci * 29);
      for (let z = 2; z < CHUNK_LEN; z += 5.4) for (const side of [-1, 1]) {
        const lz = -z - rng() * 3, d = 3.8 + rng() * 18, t = trees[Math.floor(rng() * 4)].clone(), s = 0.78 + rng() * 0.56;
        t.scale.set(s, s, s); t.position.set(trailOffsetX(2, lz) + side * d, worldElevation(2, lz) + Math.pow(clamp((d - 2.6) / 36, 0, 1), 2) * 10.5 - 0.15, lz); t.rotation.y = rng() * TAU; ch.add(t);
      }
      for (let z = 14; z < CHUNK_LEN; z += 28) {
        const bm = new THREE.Mesh(new THREE.PlaneGeometry(5.5, 22), beamMat);
        bm.position.set(trailOffsetX(2, -z) + 1.5, worldElevation(2, -z) + 8.5, -z); bm.rotation.set(0, -0.3, 0.42); ch.add(bm);
      }
      ch.position.z = -ci * CHUNK_LEN; worldGroup.add(ch); chunks.push(ch);
    }
    addParticles(worldGroup, dynamicUpdates, playerRig, 360, 44, 15, 110, 0.34, [0xea580c, 0xdc2626, 0xf59e0b, 0xfacc15], TEX.leafSprite, 0.92, 1.55, 0.95);
    return;
  }

  if (idx === 3) { // Red Canyon Desert
    renderer.toneMappingExposure = 0.96;
    configureSky({ turbidity: 10, rayleigh: 3.1, mieCoefficient: 0.0085, mieDirectionalG: 0.86, elevation: 11, azimuth: 162 });
    scene.fog = new THREE.FogExp2(0xd8885f, 0.004);
    hemiLight.color.setHex(0xffc79e); hemiLight.groundColor.setHex(0x823e24); hemiLight.intensity = 0.85;
    sunLight.color.setHex(0xffa966); sunLight.intensity = 3.35; fillLight.color.setHex(0xaa5a44); fillLight.intensity = 0.38;
    sunGlare.material.color.setHex(0xffa466);

    const cliffMat = applyUELandscapeShader(new THREE.MeshStandardMaterial({ map: TEX.sandstoneStrata, normalMap: TEX.rockNorm, vertexColors: true, roughness: 0.92 }), { rockColor: 0x9e4022, slopeStart: 0.45, slopeEnd: 0.85 });
    const trailMat = new THREE.MeshStandardMaterial({ map: TEX.crackedEarth, normalMap: TEX.detailNorm, color: 0xd98052, roughness: 0.94 });
    const cacMat = new THREE.MeshStandardMaterial({ normalMap: TEX.detailNorm, normalScale: new THREE.Vector2(0.4, 0.4), color: 0x3b6e35, roughness: 0.78 });
    const tGeo = terrainChunk(3, 210, 88, 56, (x, lz, dx, bY) => {
      const adx = Math.abs(dx), sn = periodicFbmZ(x, lz, 0.045, 1, 4);
      let y = bY - 0.1, r = 0.88, g = 0.55, b = 0.36;
      if (adx > 4) {
        const t = clamp((adx - 4) / 52, 0, 1), rawH = Math.pow(t, 1.25) * 44 + sn * 6 * t;
        const ter = Math.floor(rawH / 6.5) * 6.5 + smoothstepJS(0.18, 0.82, (rawH % 6.5) / 6.5) * 6.5;
        y = bY + lerp(rawH, ter, 0.65); const bd = Math.sin(y * 0.42 + sn * 1.4) * 0.5 + 0.5;
        r = lerp(0.76, 0.98, bd); g = lerp(0.32, 0.58, bd); b = lerp(0.18, 0.36, bd);
      }
      return { y, r, g, b };
    });
    const pGeo = trackRibbon(3, 5.2, 84, 0.03), pRng = mulberry32(4040), cacs = [0, 1, 2].map(() => makeSaguaro(pRng, cacMat));
    for (let ci = 0; ci < CHUNK_COUNT; ci++) {
      const ch = new THREE.Group();
      const tr = new THREE.Mesh(tGeo, cliffMat); tr.receiveShadow = true; ch.add(tr);
      const tl = new THREE.Mesh(pGeo, trailMat); tl.receiveShadow = true; ch.add(tl);
      const rng = mulberry32(4400 + ci * 31);
      for (let z = 4; z < CHUNK_LEN; z += 9.5) for (const side of [-1, 1]) {
        const lz = -z - rng() * 4, tx = trailOffsetX(3, lz), ey = worldElevation(3, lz), c = cacs[Math.floor(rng() * 3)].clone(), s = 0.72 + rng() * 0.62;
        c.scale.set(s, s, s); c.position.set(tx + side * (4.2 + rng() * 7.5), ey, lz); c.rotation.y = rng() * TAU; ch.add(c);
      }
      ch.position.z = -ci * CHUNK_LEN; worldGroup.add(ch); chunks.push(ch);
    }
    addParticles(worldGroup, dynamicUpdates, playerRig, 180, 56, 10, 120, 0.24, 0xf5b98c, TEX.softDot, 0.34, 1.35, 0.15);
    return;
  }

  if (idx === 4) { // Arctic Snowfield + Aurora
    renderer.toneMappingExposure = 1.08;
    configureSky({ night: true, stars: true, aurora: true, nightTop: 0x020612, nightHorizon: 0x0c273b });
    scene.fog = new THREE.FogExp2(0x0b1f33, 0.005);
    hemiLight.color.setHex(0x64f4b5); hemiLight.groundColor.setHex(0x162b44); hemiLight.intensity = 0.92;
    sunLight.color.setHex(0xcbe8ff); sunLight.intensity = 1.95; fillLight.color.setHex(0x7c3aed); fillLight.intensity = 0.45;
    const snowMat = applyUELandscapeShader(new THREE.MeshStandardMaterial({ map: TEX.detail, normalMap: TEX.snowNorm, vertexColors: true, roughness: 0.56, metalness: 0.1 }), { rockColor: 0x4b7ea8, snowColor: 0xf0f9ff, slopeStart: 0.5, slopeEnd: 0.75, snowHeight: -10 });
    const trailMat = new THREE.MeshStandardMaterial({ map: TEX.detail, normalMap: TEX.snowNorm, color: 0xdbeeff, roughness: 0.48, metalness: 0.14 });
    const barkMat = new THREE.MeshStandardMaterial({ map: TEX.brick, color: 0x3b2f28, roughness: 0.95 });
    const spMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 });
    const iceMat = new THREE.MeshPhysicalMaterial({ color: 0x93d9ff, normalMap: TEX.snowNorm, roughness: 0.16, clearcoat: 1, transparent: true, opacity: 0.88, emissive: 0x0b3652, emissiveIntensity: 0.42 });
    const tGeo = terrainChunk(4, 200, 82, 58, (x, lz, dx, bY) => {
      const adx = Math.abs(dx), dr = periodicFbmZ(x, lz, 0.048, 1, 4) * 2.8, rdg = periodicRidgedZ(x, lz, 0.032, 1, 4);
      let y = bY - 0.1; if (adx > 3.1 && adx < 7) y = bY + Math.sin(clamp((adx - 3.1) / 3.9, 0, 1) * Math.PI) * (1.2 + Math.abs(dr) * 0.55);
      else if (adx >= 7) y = bY + dr * 1.4 + Math.pow(clamp((adx - 7) / 80, 0, 1), 1.75) * 48 * (0.4 + rdg * 0.9);
      return { y, r: 0.85, g: 0.93, b: 1.0 };
    });
    const pGeo = trackRibbon(4, 4.6, 84, 0.03), pRng = mulberry32(5050), sp = [0, 1, 2].map(() => makePine(pRng, barkMat, spMat, true));
    const bGs = [noiseBoulderGeo(4.8, 2, 101, 2.3), noiseBoulderGeo(6.4, 2, 202, 1.9)];
    for (let ci = 0; ci < CHUNK_COUNT; ci++) {
      const ch = new THREE.Group();
      const tr = new THREE.Mesh(tGeo, snowMat); tr.receiveShadow = true; ch.add(tr);
      const tl = new THREE.Mesh(pGeo, trailMat); tl.receiveShadow = true; ch.add(tl);
      const rng = mulberry32(5500 + ci * 37);
      for (let z = 3; z < CHUNK_LEN; z += 7.5) for (const side of [-1, 1]) {
        if (rng() < 0.25) continue; const lz = -z - rng() * 3, p = sp[Math.floor(rng() * 3)].clone(), s = 0.68 + rng() * 0.68;
        p.scale.set(s, s, s); p.position.set(trailOffsetX(4, lz) + side * (5.4 + rng() * 19), worldElevation(4, lz) + 0.15, lz); ch.add(p);
      }
      for (let i = 0; i < 10; i++) {
        const lz = -rng() * CHUNK_LEN, b = new THREE.Mesh(bGs[i % 2], iceMat), s = 0.75 + rng() * 1.1;
        b.scale.set(s, s * 1.1, s); b.position.set(trailOffsetX(4, lz) + (i % 2 ? -1 : 1) * (16 + rng() * 34), worldElevation(4, lz) - 1.2, lz); b.castShadow = true; ch.add(b);
      }
      ch.position.z = -ci * CHUNK_LEN; worldGroup.add(ch); chunks.push(ch);
    }
    addParticles(worldGroup, dynamicUpdates, playerRig, 520, 48, 22, 110, 0.24, 0xf0f9ff, TEX.softDot, 0.9, 1.15, 1.25);
    dynamicUpdates.push((_, t) => { auroraUniforms.uTime.value = t; hemiLight.intensity = 0.85 + Math.sin(t * 0.6) * 0.18; });
    return;
  }

  if (idx === 5) { // Peaceful Countryside Village
    renderer.toneMappingExposure = 0.95;
    configureSky({ turbidity: 3.8, rayleigh: 1.4, mieCoefficient: 0.004, mieDirectionalG: 0.82, elevation: 28, azimuth: 132 });
    scene.fog = new THREE.FogExp2(0xcde2f0, 0.0036);
    hemiLight.color.setHex(0xcbe8ff); hemiLight.groundColor.setHex(0x527337); hemiLight.intensity = 0.92;
    sunLight.color.setHex(0xfff4db); sunLight.intensity = 3.05; fillLight.color.setHex(0x9bc4f2); fillLight.intensity = 0.42;

    const cobbleMat = new THREE.MeshStandardMaterial({ map: TEX.cobble, bumpMap: TEX.cobbleBump, bumpScale: 0.1, color: 0xc2b9ae, roughness: 0.88 });
    const hillMat = applyUELandscapeShader(new THREE.MeshStandardMaterial({ map: TEX.grass, normalMap: TEX.detailNorm, vertexColors: true, roughness: 0.95 }), { rockColor: 0x7c766c, slopeStart: 0.62, slopeEnd: 0.85 });
    const wallMat = new THREE.MeshStandardMaterial({ map: TEX.brick, bumpMap: TEX.brickBump, bumpScale: 0.12, color: 0xb0a596, roughness: 0.92 });
    const timberMat = new THREE.MeshStandardMaterial({ map: TEX.halfTimber, roughness: 0.86 });
    const roofMat = new THREE.MeshStandardMaterial({ map: TEX.roofTile, roughness: 0.82 });
    const woodMat = new THREE.MeshStandardMaterial({ color: 0x5c3e26, roughness: 0.92 });
    const winMat = new THREE.MeshStandardMaterial({ color: 0xffe4a8, emissive: 0xffb347, emissiveIntensity: 1.25 });
    const sailMat = new THREE.MeshStandardMaterial({ color: 0xf5ecd9, roughness: 0.88, side: THREE.DoubleSide });
    const barkMat = new THREE.MeshStandardMaterial({ map: TEX.brick, color: 0x5b4028, roughness: 0.95 });
    const leafSets = [{ mat: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }), geos: [foliageGeo(1.6, 2, 17, 0.9, '#24471b', '#6ba844')] }];
    const tGeo = terrainChunk(5, 220, 74, 52, (x, lz, dx, bY) => {
      const adx = Math.abs(dx), y = adx > 4.2 ? bY + Math.pow(clamp((adx - 4.2) / 68, 0, 1), 2) * 24 + periodicFbmZ(x, lz, 0.025, 1, 4) * 6.5 * clamp((adx - 4.2) / 68, 0, 1) : bY - 0.12;
      return { y, r: 0.5, g: 0.72, b: 0.3 };
    });
    const rGeo = trackRibbon(5, 4.8, 84, 0.03), sails = [], pRng = mulberry32(6060), trees = [0, 1].map(() => makeBroadleaf(pRng, barkMat, leafSets));
    for (let ci = 0; ci < CHUNK_COUNT; ci++) {
      const ch = new THREE.Group(), rng = mulberry32(6600 + ci * 17);
      const tr = new THREE.Mesh(tGeo, hillMat); tr.receiveShadow = true; ch.add(tr);
      const rd = new THREE.Mesh(rGeo, cobbleMat); rd.receiveShadow = true; ch.add(rd);
      for (let z = 6; z < CHUNK_LEN; z += 12) for (const side of [-1, 1]) {
        const w = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.92, 9.2), wallMat);
        w.position.set(trailOffsetX(5, -z) + side * 3.15, worldElevation(5, -z) + 0.38, -z); w.castShadow = true; ch.add(w);
      }
      for (let z = 14; z < CHUNK_LEN; z += 26) for (const side of [-1, 1]) {
        const lz = -z - rng() * 5, hg = new THREE.Group(), w = 5.6 + rng() * 1.6, d = 6.4 + rng() * 2, h = 4.0 + rng() * 0.8;
        const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), timberMat); body.position.y = h * 0.5 + 0.4; body.castShadow = true; hg.add(body);
        const sh = new THREE.Shape(); sh.moveTo(-w * 0.6, 0); sh.lineTo(0, 2.8); sh.lineTo(w * 0.6, 0); sh.closePath();
        const rf = new THREE.Mesh(new THREE.ExtrudeGeometry(sh, { depth: d + 0.8, bevelEnabled: false }).translate(0, 0, -(d + 0.8) * 0.5), roofMat);
        rf.position.y = h + 0.4; rf.castShadow = true; hg.add(rf);
        for (const wx of [-w * 0.28, w * 0.28]) { const wn = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.95, 0.14), winMat); wn.position.set(wx, 2.2, d * 0.5 + 0.05); hg.add(wn); }
        hg.position.set(trailOffsetX(5, lz) + side * (10 + rng() * 3.5), worldElevation(5, lz) - 0.1, lz); hg.rotation.y = side > 0 ? -Math.PI * 0.5 : Math.PI * 0.5; ch.add(hg);
      }
      for (let z = 5; z < CHUNK_LEN; z += 11) for (const side of [-1, 1]) {
        const t = trees[Math.floor(rng() * 2)].clone(), s = 0.72 + rng() * 0.5; t.scale.set(s, s, s);
        t.position.set(trailOffsetX(5, -z) + side * (6.2 + rng() * 18), worldElevation(5, -z), -z); ch.add(t);
      }
      const wm = new THREE.Group(), tw = new THREE.Mesh(new THREE.CylinderGeometry(2.1, 3.8, 12.5, 10), wallMat); tw.position.y = 6; tw.castShadow = true; wm.add(tw);
      const cp = new THREE.Mesh(new THREE.ConeGeometry(2.6, 2.8, 10), roofMat); cp.position.y = 13.4; wm.add(cp);
      const hub = new THREE.Group(); hub.position.set(0, 10.6, 2.65);
      for (let i = 0; i < 4; i++) {
        const arm = new THREE.Group(); arm.rotation.z = (i / 4) * TAU;
        const sp = new THREE.Mesh(new THREE.BoxGeometry(0.28, 7.6, 0.22), woodMat); sp.position.y = 3.8; arm.add(sp);
        const cl = new THREE.Mesh(new THREE.PlaneGeometry(1.55, 6.2), sailMat); cl.position.set(0.86, 4.1, 0.12); arm.add(cl); hub.add(arm);
      }
      wm.add(hub); sails.push(hub); wm.position.set((ci % 2 ? -1 : 1) * 34, worldElevation(5, -60) + 4.4, -60); ch.add(wm);
      ch.position.z = -ci * CHUNK_LEN; worldGroup.add(ch); chunks.push(ch);
    }
    dynamicUpdates.push((dt) => { for (let i = 0; i < sails.length; i++) sails[i].rotation.z -= dt * 0.52; });
    return;
  }

  if (idx === 6) { // Modern Sunset Metropolis
    renderer.toneMappingExposure = 0.98;
    configureSky({ turbidity: 8.6, rayleigh: 2.8, mieCoefficient: 0.008, mieDirectionalG: 0.88, elevation: 9, azimuth: 170 });
    scene.fog = new THREE.FogExp2(0xdf9e7d, 0.0034);
    hemiLight.color.setHex(0xffc99e); hemiLight.groundColor.setHex(0x3a3442); hemiLight.intensity = 0.88;
    sunLight.color.setHex(0xffa664); sunLight.intensity = 3.2; fillLight.color.setHex(0x7c8cb8); fillLight.intensity = 0.48;
    sunGlare.material.color.setHex(0xffb470);

    const roadMat = new THREE.MeshStandardMaterial({ map: TEX.asphaltCity, normalMap: TEX.detailNorm, normalScale: new THREE.Vector2(0.35, 0.35), roughness: 0.72, metalness: 0.14 });
    const gMat = new THREE.MeshPhysicalMaterial({ map: TEX.glassTower, emissive: 0xffffff, emissiveMap: TEX.glassTowerEmit, emissiveIntensity: 0.95, metalness: 0.72, roughness: 0.12, clearcoat: 1, envMapIntensity: 1.6 });
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.84, roughness: 0.32 });
    const walkMat = new THREE.MeshStandardMaterial({ map: TEX.detail, color: 0x9ca3af, roughness: 0.88 });
    const poolMat = new THREE.MeshBasicMaterial({ map: makeCanvasTex(128, 128, (c) => { const g = c.createRadialGradient(64, 64, 4, 64, 64, 62); g.addColorStop(0, 'rgba(255,214,138,0.45)'); g.addColorStop(1, 'rgba(255,214,138,0)'); c.fillStyle = g; c.fillRect(0, 0, 128, 128); }), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    const rGeo = trackRibbon(6, 12.0, 64, 0.03);
    for (let ci = 0; ci < CHUNK_COUNT; ci++) {
      const ch = new THREE.Group(), rng = mulberry32(7700 + ci * 23);
      const rd = new THREE.Mesh(rGeo, roadMat); rd.receiveShadow = true; ch.add(rd);
      const ap = new THREE.Mesh(new THREE.PlaneGeometry(240, CHUNK_LEN).rotateX(-Math.PI / 2), walkMat); ap.position.set(0, -0.45, -CHUNK_LEN * 0.5); ap.receiveShadow = true; ch.add(ap);
      for (let z = 8; z < CHUNK_LEN; z += 18) for (const side of [-1, 1]) {
        const bw = 11 + rng() * 6, bh = 38 + rng() * 68, b = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, 12 + rng() * 5), gMat);
        b.position.set(side * (16.5 + bw * 0.5), worldElevation(6, -z) + bh * 0.5 - 0.5, -z); b.castShadow = true; b.receiveShadow = true; ch.add(b);
      }
      for (let z = 6; z < CHUNK_LEN; z += 16) for (const side of [-1, 1]) {
        const ey = worldElevation(6, -z);
        const pl = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.14, 6.2, 8), steelMat); pl.position.set(side * 6.5, ey + 3.1, -z); ch.add(pl);
        const bb = new THREE.Mesh(new THREE.SphereGeometry(0.24, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffe4a1 })); bb.position.set(side * 4.6, ey + 5.95, -z); ch.add(bb);
        const po = new THREE.Mesh(new THREE.PlaneGeometry(8.5, 8.5).rotateX(-Math.PI / 2), poolMat); po.position.set(side * 4, ey + 0.06, -z); ch.add(po);
      }
      const br = new THREE.Mesh(new THREE.BoxGeometry(28, 3.8, 4.2), new THREE.MeshPhysicalMaterial({ color: 0xbae6fd, transparent: true, opacity: 0.45, roughness: 0.1, metalness: 0.55 }));
      br.position.set(0, worldElevation(6, -60) + 9, -60); ch.add(br);
      ch.position.z = -ci * CHUNK_LEN; worldGroup.add(ch); chunks.push(ch);
    }
    return;
  }

  if (idx === 7) { // Neon Cyberpunk City
    renderer.toneMappingExposure = 1.18;
    configureSky({ night: true, stars: true, nightTop: 0x050214, nightHorizon: 0x260b3d });
    scene.fog = new THREE.FogExp2(0x160a2a, 0.005);
    hemiLight.color.setHex(0x8b5cf6); hemiLight.groundColor.setHex(0x0a1628); hemiLight.intensity = 0.85;
    sunLight.color.setHex(0x00f0ff); sunLight.intensity = 1.2; fillLight.color.setHex(0xff2bd6); fillLight.intensity = 0.95;

    const roadMat = new THREE.MeshPhysicalMaterial({ map: TEX.cyberRoad, roughnessMap: TEX.cyberRoadRough, roughness: 0.34, metalness: 0.38, clearcoat: 1, clearcoatRoughness: 0.1, emissive: 0x0b1630, emissiveIntensity: 0.35 });
    const towerMat = new THREE.MeshStandardMaterial({ color: 0x0b1020, emissive: 0xffffff, emissiveMap: TEX.cyberTowerEmit, emissiveIntensity: 1.45, metalness: 0.65, roughness: 0.32 });
    const aC = new THREE.MeshBasicMaterial({ color: 0x00f0ff }), aM = new THREE.MeshBasicMaterial({ color: 0xff2bd6 });
    const sMs = TEX.cyberSigns.map((t) => new THREE.MeshBasicMaterial({ map: t, transparent: true, opacity: 0.95, side: THREE.DoubleSide }));
    const lc = new THREE.PointLight(0x00f0ff, 26, 36, 1.4), lm = new THREE.PointLight(0xff2bd6, 26, 36, 1.4);
    worldGroup.add(lc); worldGroup.add(lm);
    const rGeo = trackRibbon(7, 10.6, 64, 0.03);
    for (let ci = 0; ci < CHUNK_COUNT; ci++) {
      const ch = new THREE.Group(), rng = mulberry32(8800 + ci * 41);
      ch.add(new THREE.Mesh(rGeo, roadMat));
      for (let z = 10; z < CHUNK_LEN; z += 20) for (const side of [-1, 1]) {
        const bw = 11 + rng() * 6, bh = 46 + rng() * 75, b = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, 13), towerMat);
        b.position.set(side * (14.5 + bw * 0.5), bh * 0.5 - 0.5, -z); ch.add(b);
        const sg = new THREE.Mesh(new THREE.PlaneGeometry(8.2, 4.1), sMs[Math.floor(rng() * sMs.length)]);
        sg.position.set(side * 11.4, 10 + rng() * 14, -z); sg.rotation.y = side > 0 ? -Math.PI * 0.5 : Math.PI * 0.5; ch.add(sg);
      }
      for (let z = 15; z < CHUNK_LEN; z += 20) {
        const m = (z / 20) % 2 === 0 ? aC : aM, ag = new THREE.Group();
        const top = new THREE.Mesh(new THREE.BoxGeometry(11.6, 0.4, 0.4), m); top.position.y = 7.4; ag.add(top);
        const cl = new THREE.Mesh(new THREE.BoxGeometry(0.4, 7.6, 0.4), m); cl.position.set(-5.7, 3.6, 0); ag.add(cl);
        const cr = cl.clone(); cr.position.x = 5.7; ag.add(cr); ag.position.set(0, worldElevation(7, -z), -z); ch.add(ag);
      }
      ch.position.z = -ci * CHUNK_LEN; worldGroup.add(ch); chunks.push(ch);
    }
    addParticles(worldGroup, dynamicUpdates, playerRig, 240, 44, 14, 110, 0.28, [0x00f0ff, 0xff2bd6, 0xa855f7], TEX.softDot, 0.5, 1.1, 0.3, true);
    dynamicUpdates.push(() => { lc.position.set(-4.5, playerRig.position.y + 3.2, playerRig.position.z - 12); lm.position.set(4.5, playerRig.position.y + 3.2, playerRig.position.z - 22); });
    return;
  }

  if (idx === 8) { // Deep Space Orbital Track (NASA/Three.js Earth & Moon)
    renderer.toneMappingExposure = 1.08;
    configureSky({ night: true, stars: true, nightTop: 0x01030a, nightHorizon: 0x04091a });
    scene.fog = new THREE.FogExp2(0x020612, 0.0012);
    hemiLight.color.setHex(0x88cfff); hemiLight.groundColor.setHex(0x0b1730); hemiLight.intensity = 0.72;
    sunLight.color.setHex(0xfff8ef); sunLight.intensity = 2.9; fillLight.color.setHex(0x38bdf8); fillLight.intensity = 0.45;
    const neb = new THREE.Mesh(new THREE.SphereGeometry(1050, 36, 22), new THREE.MeshBasicMaterial({ map: TEX.nebulaSky, side: THREE.BackSide, depthWrite: false, fog: false }));
    skyGroup.add(neb); skyExtras.push(neb);
    const earth = new THREE.Mesh(new THREE.SphereGeometry(95, 48, 36), new THREE.MeshStandardMaterial({ map: TEX.earth, roughness: 0.72 }));
    earth.position.set(135, 38, -360); skyGroup.add(earth); skyExtras.push(earth);
    const atmo = new THREE.Mesh(new THREE.SphereGeometry(102, 48, 36), new THREE.ShaderMaterial({ side: THREE.BackSide, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, vertexShader: `varying vec3 vN,vV;void main(){vN=normalize(normalMatrix*normal);vec4 mv=modelViewMatrix*vec4(position,1.0);vV=normalize(-mv.xyz);gl_Position=projectionMatrix*mv;}`, fragmentShader: `varying vec3 vN,vV;void main(){gl_FragColor=vec4(0.28,0.68,1.0,1.0)*clamp(pow(0.68-dot(vN,vV),3.0),0.0,1.0)*1.45;}` }));
    atmo.position.copy(earth.position); skyGroup.add(atmo); skyExtras.push(atmo);
    const moon = new THREE.Mesh(new THREE.SphereGeometry(28, 36, 28), new THREE.MeshStandardMaterial({ map: TEX.moon, roughness: 0.96 }));
    moon.position.set(-145, 72, -310); skyGroup.add(moon); skyExtras.push(moon);
    const brMat = new THREE.MeshPhysicalMaterial({ map: TEX.energyBridge, emissive: 0x0284c7, emissiveMap: TEX.energyBridge, emissiveIntensity: 1.05, transparent: true, opacity: 0.85, roughness: 0.14, side: THREE.DoubleSide });
    const railMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1, metalness: 0.88, roughness: 0.22 });
    const astMat = new THREE.MeshStandardMaterial({ map: TEX.detail, normalMap: TEX.rockNorm, color: 0x7c7872, roughness: 0.92 });
    const rGeo = trackRibbon(8, 5.2, 72, 0), asts = [], aG = noiseBoulderGeo(3.2, 2, 91, 0.82);
    for (let ci = 0; ci < CHUNK_COUNT; ci++) {
      const ch = new THREE.Group(), rng = mulberry32(9900 + ci * 43);
      ch.add(new THREE.Mesh(rGeo, brMat));
      for (let z = 0; z < CHUNK_LEN; z += 10) for (const side of [-1, 1]) {
        const py = new THREE.Mesh(new THREE.BoxGeometry(0.32, 1.35, 0.32), railMat); py.position.set(side * 2.75, worldElevation(8, -z) + 0.55, -z); ch.add(py);
        const rl = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.16, 10.2), railMat); rl.position.set(side * 2.75, worldElevation(8, -z) + 1.15, -z - 5); ch.add(rl);
      }
      for (let i = 0; i < 12; i++) {
        const a = new THREE.Mesh(aG, astMat), s = 0.65 + rng() * 1.4; a.scale.set(s, s, s);
        a.position.set((i % 2 ? -1 : 1) * (14 + rng() * 48), (rng() - 0.5) * 32, -rng() * CHUNK_LEN);
        a.userData.sp = (rng() - 0.5) * 0.4; ch.add(a); asts.push(a);
      }
      ch.position.z = -ci * CHUNK_LEN; worldGroup.add(ch); chunks.push(ch);
    }
    const wG = new THREE.BufferGeometry(), wp = new Float32Array(360 * 3);
    for (let i = 0; i < 360; i++) { wp[i * 3] = (Math.random() - 0.5) * 44; wp[i * 3 + 1] = (Math.random() - 0.3) * 22; wp[i * 3 + 2] = -Math.random() * 130 + 14; }
    wG.setAttribute('position', new THREE.BufferAttribute(wp, 3));
    const wPts = new THREE.Points(wG, new THREE.PointsMaterial({ size: 0.28, map: TEX.softDot, color: 0xbae6fd, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }));
    wPts.frustumCulled = false; worldGroup.add(wPts);
    dynamicUpdates.push((dt, t) => {
      earth.rotation.y += dt * 0.032; moon.rotation.y += dt * 0.05; TEX.energyBridge.offset.y = -(t * 0.45) % 1;
      for (let i = 0; i < asts.length; i++) { asts[i].rotation.x += asts[i].userData.sp * dt; asts[i].rotation.y += asts[i].userData.sp * dt; }
      const spd = Math.max(2, getSpeedKmh() * 1.8);
      for (let i = 0; i < wp.length; i += 3) { wp[i + 2] += spd * dt; if (wp[i + 2] > playerRig.position.z + 18) wp[i + 2] -= 130; if (wp[i + 2] < playerRig.position.z - 112) wp[i + 2] += 130; }
      wPts.geometry.attributes.position.needsUpdate = true;
    });
    return;
  }

  // World 10: Floating Sky Islands
  renderer.toneMappingExposure = 0.96;
  configureSky({ turbidity: 2.8, rayleigh: 1.5, mieCoefficient: 0.004, mieDirectionalG: 0.8, elevation: 36, azimuth: 124 });
  scene.fog = new THREE.FogExp2(0xcde7fa, 0.0026);
  hemiLight.color.setHex(0xe0f2fe); hemiLight.groundColor.setHex(0x88b5d4); hemiLight.intensity = 1.05;
  sunLight.color.setHex(0xfff7e6); sunLight.intensity = 3.15; fillLight.color.setHex(0xa5d8ff); fillLight.intensity = 0.55;
  const stMat = new THREE.MeshStandardMaterial({ map: TEX.ancientStone, normalMap: TEX.rockNorm, roughness: 0.88 });
  const rkMat = new THREE.MeshStandardMaterial({ map: TEX.detail, normalMap: TEX.rockNorm, color: 0x7c756c, roughness: 0.92 });
  const grMat = new THREE.MeshStandardMaterial({ map: TEX.grass, color: 0x79b84c, roughness: 0.9 });
  const barkMat = new THREE.MeshStandardMaterial({ map: TEX.brick, color: 0x5c422c, roughness: 0.94 });
  const lSets = [{ mat: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78 }), geos: [foliageGeo(1.4, 2, 45, 0.9, '#2c5a27', '#79c246')] }];
  const wfMat = new THREE.MeshBasicMaterial({ map: TEX.waterfall, transparent: true, opacity: 0.82, side: THREE.DoubleSide, depthWrite: false });
  const clMat = new THREE.SpriteMaterial({ map: TEX.cloudPuff, transparent: true, opacity: 0.78, depthWrite: false });
  const rGeo = trackRibbon(9, 5.2, 72, 0.03), isls = [], pRng = mulberry32(10101);
  for (let ci = 0; ci < CHUNK_COUNT; ci++) {
    const ch = new THREE.Group();
    const br = new THREE.Mesh(rGeo, stMat); br.receiveShadow = true; br.castShadow = true; ch.add(br);
    for (let z = 0; z < CHUNK_LEN; z += 10) for (const side of [-1, 1]) {
      const w = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.78, 9.6), stMat); w.position.set(side * 2.65, worldElevation(9, -z) + 0.38, -z - 5); w.castShadow = true; ch.add(w);
    }
    for (let i = 0; i < 6; i++) {
      const side = i % 2 ? -1 : 1, r = 5.5 + pRng() * 9.5, ig = new THREE.Group();
      const ug = new THREE.ConeGeometry(r, r * 2.1, 14, 5).rotateX(Math.PI), up = ug.attributes.position;
      for (let k = 0; k < up.count; k++) { const x = up.getX(k), y = up.getY(k), z = up.getZ(k), n = 0.72 + 0.5 * (noise3D(x * 0.22 + r, y * 0.22, z * 0.22) * 0.5 + 0.5); up.setXYZ(k, x * n, y, z * n); }
      ug.computeVertexNormals(); const un = new THREE.Mesh(ug, rkMat); un.position.y = -r * 1.05; ig.add(un);
      const cp = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.02, r * 0.95, 1.4, 14), grMat); cp.position.y = 0.45; ig.add(cp);
      const tr = makeBroadleaf(pRng, barkMat, lSets); tr.scale.setScalar(0.65); tr.position.y = 1.0; ig.add(tr);
      if (i % 2 === 0) { const wf = new THREE.Mesh(new THREE.PlaneGeometry(r * 0.42, 34), wfMat); wf.position.set(0, -16, r * 0.92); ig.add(wf); }
      const by = worldElevation(9, -i * 20) + (pRng() - 0.35) * 16;
      ig.position.set(side * (16 + r + pRng() * 24), by, -i * 20 - 4); ig.userData = { by, ph: pRng() * TAU }; ch.add(ig); isls.push(ig);
    }
    for (let c = 0; c < 18; c++) { const sp = new THREE.Sprite(clMat), sc = 20 + pRng() * 34; sp.scale.set(sc * 1.65, sc * 0.82, 1); sp.position.set((pRng() - 0.5) * 160, -16 - pRng() * 24 + (c % 5 ? 0 : 38), -pRng() * CHUNK_LEN); ch.add(sp); }
    ch.position.z = -ci * CHUNK_LEN; worldGroup.add(ch); chunks.push(ch);
  }
  dynamicUpdates.push((_, t) => { TEX.waterfall.offset.y = (t * 0.55) % 1; for (let i = 0; i < isls.length; i++) isls[i].position.y = isls[i].userData.by + Math.sin(t * 0.45 + isls[i].userData.ph) * 0.85; });
}