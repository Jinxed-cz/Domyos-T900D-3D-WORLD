import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { TAU, CHUNK_LEN, CHUNK_COUNT, clamp, lerp, worldElevation, trailOffsetX, worldSlopePct, createTextureBank, createSunGlareSprite } from './ue-engine.js';
import { WORLD_DEFS, buildWorld } from './worlds.js';

const PEER_PREFIX = 'domyos-t900d-';
const CMD_THROTTLE_MS = 1500, SPEED_DELTA_MIN = 0.2, INCLINE_DELTA_MIN = 0.5;
const state = {
  worldIdx: 0, level: 1, actualSpeedKmh: 0, actualInclinePct: 0, targetSpeedKmh: 5, targetInclinePct: 0, terrainSlopePct: 0,
  distanceKm: 0, elapsedSec: 0, calories: 0, distMeters: 0, beltStarted: false, demoMode: false, passthrough: false, hudHidden: false,
  source: 'idle', modelName: 'Domyos Auto', hwMaxSpeed: 18, hwMinSpeed: 0.5, hwMaxIncline: 10, hwMinIncline: 0,
  lastCmdTimeMs: 0, lastSentSpeed: -99, lastSentIncline: -99, roomCode: '', clientInputCode: '', inVRKeypad: false,
  hostConnectedToVR: false, clientConnectedToHost: false, currentElev: 0, bloomEnabled: true, quality: 'high'
};

const _v3 = new THREE.Vector3(), _v3b = new THREE.Vector3(), _rotMat = new THREE.Matrix4();
const showToast = (msg, ms = 2500) => { const el = document.getElementById('toast'); el.textContent = msg; el.classList.add('show'); clearTimeout(showToast._t); showToast._t = setTimeout(() => el.classList.remove('show'), ms); };
const fmtTime = (s) => `${String(Math.floor(Math.max(0, s) / 60)).padStart(2, '0')}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, '0')}`;
const roundRectSafe = (c, x, y, w, h, r) => { c.beginPath(); c.roundRect ? c.roundRect(x, y, w, h, r) : c.rect(x, y, w, h); };

// Renderer + HDR Post-Processing (Desktop) / Native Stereo (Meta Quest 3)
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.xr.enabled = true;
document.getElementById('canvas-container').appendChild(renderer.domElement);

const MAX_ANISO = Math.min(16, renderer.capabilities.getMaxAnisotropy() || 1);
const TEX = createTextureBank(MAX_ANISO);
const scene = new THREE.Scene(); scene.fog = new THREE.FogExp2(0xbfd9ee, 0.004);
const playerRig = new THREE.Group(); scene.add(playerRig);
const camera = new THREE.PerspectiveCamera(68, window.innerWidth / window.innerHeight, 0.1, 2200);
camera.position.set(0, 1.62, 0); playerRig.add(camera);

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloomPass = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.32, 0.55, 0.92);
composer.addPass(bloomPass);
composer.addPass(new OutputPass());

// Sky, stars, night sphere, aurora & sun glare
const skyGroup = new THREE.Group(); scene.add(skyGroup);
const sky = new Sky(); sky.scale.setScalar(1200); sky.frustumCulled = false; skyGroup.add(sky);
const sunGlare = createSunGlareSprite(0xfff3d1); skyGroup.add(sunGlare);
const starGeo = new THREE.BufferGeometry();
{ const p = new Float32Array(2600 * 3); for (let i = 0; i < 2600; i++) { const th = Math.random() * TAU, ph = Math.acos(Math.random() * 1.92 - 0.96); p[i * 3] = 820 * Math.sin(ph) * Math.cos(th); p[i * 3 + 1] = 820 * Math.cos(ph); p[i * 3 + 2] = 820 * Math.sin(ph) * Math.sin(th); } starGeo.setAttribute('position', new THREE.BufferAttribute(p, 3)); }
const starDome = new THREE.Points(starGeo, new THREE.PointsMaterial({ size: 2.3, color: 0xffffff, transparent: true, opacity: 0.92, depthWrite: false, fog: false }));
starDome.visible = false; skyGroup.add(starDome);
const nightSphere = new THREE.Mesh(new THREE.SphereGeometry(900, 28, 18), new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, fog: false, uniforms: { uTop: { value: new THREE.Color(0x020612) }, uHorizon: { value: new THREE.Color(0x0d2238) } }, vertexShader: `varying vec3 vW;void main(){vW=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`, fragmentShader: `uniform vec3 uTop,uHorizon;varying vec3 vW;void main(){gl_FragColor=vec4(mix(uHorizon,uTop,pow(clamp(vW.y,0.0,1.0),0.55)),1.0);}` }));
nightSphere.visible = false; skyGroup.add(nightSphere);

const auroraUniforms = { uTime: { value: 0 } };
const auroraGroup = new THREE.Group();
[0.3, 2.1, 4.4].forEach((sd, i) => {
  const g = new THREE.PlaneGeometry(1, 185, 84, 16), pos = g.attributes.position;
  for (let k = 0; k < pos.count; k++) { const u = pos.getX(k) + 0.5, v = pos.getY(k) / 185 + 0.5, a = -1.2 + u * 2.4, r = 420 + i * 70 + Math.sin(u * TAU * 2.2 + sd) * 30; pos.setXYZ(k, Math.sin(a) * r, 58 + i * 16 + v * 185, -Math.cos(a) * r); }
  auroraGroup.add(new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: { uTime: auroraUniforms.uTime, uSeed: { value: sd } }, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false, vertexShader: `uniform float uTime,uSeed;varying vec2 vUv;void main(){vUv=uv;vec3 p=position;p.x+=sin(uv.x*14.0+uTime*0.45+uSeed)*12.0*uv.y;gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.0);}`, fragmentShader: `uniform float uTime,uSeed;varying vec2 vUv;void main(){float r=0.5+0.5*sin(vUv.x*42.0+uTime*0.7+uSeed);float b=sin(vUv.x*3.14159)*smoothstep(0.0,0.18,vUv.y)*(1.0-smoothstep(0.28,1.0,vUv.y));vec3 c=mix(vec3(0.08,1.0,0.56),vec3(0.62,0.24,0.98),smoothstep(0.2,0.92,vUv.y));gl_FragColor=vec4(c*r*b*1.2,r*b*0.9);}` })));
});
auroraGroup.visible = false; skyGroup.add(auroraGroup);

const hemiLight = new THREE.HemisphereLight(0xcbe8ff, 0x4b5563, 0.85); scene.add(hemiLight);
const sunLight = new THREE.DirectionalLight(0xfff4dd, 3.0); sunLight.castShadow = true; sunLight.shadow.mapSize.set(2048, 2048);
sunLight.shadow.camera.near = 5; sunLight.shadow.camera.far = 220; sunLight.shadow.camera.left = -46; sunLight.shadow.camera.right = 46; sunLight.shadow.camera.top = 46; sunLight.shadow.camera.bottom = -46; sunLight.shadow.bias = -0.0005; sunLight.shadow.normalBias = 0.03;
scene.add(sunLight); scene.add(sunLight.target);
const fillLight = new THREE.DirectionalLight(0x8ec5ff, 0.45); fillLight.position.set(-40, 28, 30); scene.add(fillLight);
const sunOffset = new THREE.Vector3(60, 72, -55);
const worldGroup = new THREE.Group(); scene.add(worldGroup);
const skyExtras = [], chunks = [], dynamicUpdates = [];
const pmrem = new THREE.PMREMGenerator(renderer); let envRT = null;

function configureSky(cfg) {
  const u = sky.material.uniforms;
  u.turbidity.value = cfg.turbidity ?? 3.5; u.rayleigh.value = cfg.rayleigh ?? 1.4;
  u.mieCoefficient.value = cfg.mieCoefficient ?? 0.005; u.mieDirectionalG.value = cfg.mieDirectionalG ?? 0.82;
  const sv = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - (cfg.elevation ?? 24)), THREE.MathUtils.degToRad(cfg.azimuth ?? 140));
  u.sunPosition.value.copy(sv); sunOffset.copy(sv).multiplyScalar(95); sunGlare.position.copy(sv).multiplyScalar(780);
  sky.visible = !cfg.night; nightSphere.visible = !!cfg.night; starDome.visible = !!cfg.stars; auroraGroup.visible = !!cfg.aurora;
  if (cfg.night) { nightSphere.material.uniforms.uTop.value.setHex(cfg.nightTop || 0x020612); nightSphere.material.uniforms.uHorizon.value.setHex(cfg.nightHorizon || 0x0d2238); scene.environment = null; }
  else { if (envRT) envRT.dispose(); const es = new THREE.Scene(), ek = sky.clone(); ek.scale.setScalar(100); es.add(ek); envRT = pmrem.fromScene(es, 0.04); scene.environment = envRT.texture; }
}

function loadWorld(idx) {
  dynamicUpdates.length = 0; chunks.length = 0;
  while (skyExtras.length) { const o = skyExtras.pop(); skyGroup.remove(o); o.geometry?.dispose(); o.material?.dispose?.(); }
  while (worldGroup.children.length) { const c = worldGroup.children[0]; c.traverse((o) => { o.geometry?.dispose(); if (o.material && !Array.isArray(o.material)) o.material.dispose(); }); worldGroup.remove(c); }
  state.worldIdx = idx; state.distMeters = 0; state.currentElev = worldElevation(idx, 0); playerRig.position.set(trailOffsetX(idx, 0), state.currentElev, 0);
  buildWorld(idx, { scene, worldGroup, skyGroup, skyExtras, chunks, dynamicUpdates, TEX, renderer, hemiLight, sunLight, fillLight, sunGlare, configureSky, auroraUniforms, playerRig, getSpeedKmh: () => state.actualSpeedKmh });
  updateAmbience(WORLD_DEFS[idx].sound);
  document.querySelectorAll('.world-btn').forEach((b, i) => b.classList.toggle('active', i === idx));
  drawVRConsole(); showToast(`${WORLD_DEFS[idx].icon} ${WORLD_DEFS[idx].name}`);
}

// Non-mirrored curved VR HUD + 1:1 XR laser aiming
const CW = 1024, CH = 512, vrCanvas = document.createElement('canvas'); vrCanvas.width = CW; vrCanvas.height = CH;
const vrCtx = vrCanvas.getContext('2d'), vrTex = new THREE.CanvasTexture(vrCanvas); vrTex.colorSpace = THREE.SRGBColorSpace;
function inwardArcGeo(r, h, arc, sx = 44) {
  const g = new THREE.BufferGeometry(), v = [], n = [], u = [], ix = [];
  for (let j = 0; j <= 1; j++) for (let i = 0; i <= sx; i++) {
    const fu = i / sx, a = (fu - 0.5) * arc;
    v.push(r * Math.sin(a), (j - 0.5) * h, -r * Math.cos(a)); n.push(-Math.sin(a), 0, Math.cos(a)); u.push(fu, j);
  }
  for (let i = 0; i < sx; i++) { const a = i, b = i + 1, d = sx + 1 + i, c = d + 1; ix.push(a, b, d, b, c, d); }
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2)); g.setIndex(ix); return g;
}
const vrConsole = { group: new THREE.Group(), buttons: [], hover: null };
const vrScreen = new THREE.Mesh(inwardArcGeo(2.15, 0.92, THREE.MathUtils.degToRad(56)), new THREE.MeshBasicMaterial({ map: vrTex, transparent: true, opacity: 0.96, side: THREE.FrontSide }));
vrConsole.group.add(vrScreen); vrConsole.group.position.set(0, 1.38, 0); vrConsole.group.visible = false; playerRig.add(vrConsole.group);
const vrBtn = (id, label, x, y, w, h, bg) => {
  vrConsole.buttons.push({ id, x, y, w, h });
  vrCtx.fillStyle = vrConsole.hover === id ? '#38bdf8' : bg; roundRectSafe(vrCtx, x, y, w, h, 14); vrCtx.fill();
  vrCtx.fillStyle = vrConsole.hover === id ? '#020617' : '#fff'; vrCtx.font = 'bold 24px system-ui'; vrCtx.textAlign = 'center'; vrCtx.textBaseline = 'middle'; vrCtx.fillText(label, x + w / 2, y + h / 2);
};
function drawVRConsole() {
  vrConsole.buttons = []; vrCtx.clearRect(0, 0, CW, CH);
  vrCtx.fillStyle = 'rgba(7,13,25,0.88)'; roundRectSafe(vrCtx, 10, 10, CW - 20, CH - 20, 26); vrCtx.fill();
  if (state.inVRKeypad) {
    vrCtx.fillStyle = '#38bdf8'; vrCtx.font = 'bold 28px system-ui'; vrCtx.textAlign = 'center'; vrCtx.fillText('🥽 Link to Phone — 4-Digit Code', CW / 2, 54);
    vrCtx.fillStyle = '#020617'; roundRectSafe(vrCtx, 292, 82, 440, 74, 16); vrCtx.fill(); vrCtx.fillStyle = '#38bdf8'; vrCtx.font = 'bold 48px monospace'; vrCtx.fillText(state.clientInputCode.padEnd(4, '_'), CW / 2, 122);
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'CLR', '0', 'BACK'].forEach((k, i) => vrBtn('kp_' + k, k, 292 + (i % 3) * 152, 174 + Math.floor(i / 3) * 66, 136, 56, '#1e293b'));
    vrBtn('kp_connect', 'Connect', 760, 240, 210, 86, '#16a34a'); vrBtn('kp_close', 'Close', 54, 240, 210, 86, '#334155'); vrTex.needsUpdate = true; return;
  }
  vrCtx.fillStyle = '#fff'; vrCtx.font = 'bold 24px system-ui'; vrCtx.textAlign = 'left'; vrCtx.fillText(`${WORLD_DEFS[state.worldIdx].icon} ${WORLD_DEFS[state.worldIdx].name}`, 40, 52);
  [['LEVEL', state.level, '#c084fc'], ['SLOPE %', state.terrainSlopePct.toFixed(1), '#fbbf24'], ['TARGET', state.targetSpeedKmh.toFixed(1), '#38bdf8'], ['ACTUAL', state.actualSpeedKmh.toFixed(1), '#4ade80']].forEach(([k, v, col], i) => {
    const cx = 36 + i * 242; vrCtx.fillStyle = 'rgba(15,23,42,0.92)'; roundRectSafe(vrCtx, cx, 84, 226, 132, 18); vrCtx.fill();
    vrCtx.fillStyle = '#94a3b8'; vrCtx.font = 'bold 16px system-ui'; vrCtx.fillText(k, cx + 18, 114);
    vrCtx.fillStyle = col; vrCtx.font = 'bold 54px monospace'; vrCtx.fillText(String(v), cx + 18, 174);
  });
  vrBtn('lvl_down', '- 1 Level', 36, 290, 210, 82, '#581c87'); vrBtn('lvl_up', '+ 1 Level', 262, 290, 210, 82, '#6b21a8');
  vrBtn('link_phone', '🥽 Link to Phone', 488, 290, 276, 82, '#15803d'); vrBtn('estop', 'STOP 0%', 780, 290, 208, 82, '#dc2626');
  vrBtn('prev_w', '◀ Prev World', 36, 392, 250, 74, '#1e293b'); vrBtn('next_w', 'Next World ▶', 302, 392, 250, 74, '#1e293b');
  vrBtn('demo', state.demoMode ? 'Demo: ON' : 'Demo: OFF', 568, 392, 200, 74, state.demoMode ? '#0284c7' : '#1e293b'); vrBtn('pt', 'Passthrough', 784, 392, 204, 74, state.passthrough ? '#0284c7' : '#1e293b');
  vrTex.needsUpdate = true;
}
function handleVRBtn(id) {
  if (id === 'lvl_down') changeLevel(-1); else if (id === 'lvl_up') changeLevel(1); else if (id === 'estop') triggerEStop();
  else if (id === 'link_phone') { state.inVRKeypad = true; drawVRConsole(); } else if (id === 'kp_close') { state.inVRKeypad = false; drawVRConsole(); }
  else if (id === 'kp_connect') { state.inVRKeypad = false; connectClient(state.clientInputCode); drawVRConsole(); }
  else if (id.startsWith('kp_')) { const k = id.slice(3); state.clientInputCode = k === 'CLR' ? '' : (k === 'BACK' ? state.clientInputCode.slice(0, -1) : (state.clientInputCode + k).slice(0, 4)); drawVRConsole(); }
  else if (id === 'prev_w') loadWorld((state.worldIdx + 9) % 10); else if (id === 'next_w') loadWorld((state.worldIdx + 1) % 10);
  else if (id === 'demo') toggleDemo(); else if (id === 'pt') togglePassthrough();
}
const raycaster = new THREE.Raycaster(), reticle = new THREE.Mesh(new THREE.RingGeometry(0.012, 0.022, 24), new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, depthTest: false }));
reticle.visible = false; scene.add(reticle);
const ctrls = [0, 1].map((i) => {
  const c = renderer.xr.getController(i), ln = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]), new THREE.LineBasicMaterial({ color: 0x38bdf8 }));
  ln.scale.z = 3; c.add(ln); c.userData = { ln, hit: null }; c.addEventListener('selectstart', () => c.userData.hit && handleVRBtn(c.userData.hit)); playerRig.add(c); return c;
});
function updateXR() {
  if (!renderer.xr.isPresenting) { reticle.visible = false; return; }
  vrConsole.group.updateMatrixWorld(true); let any = false, hov = null;
  for (const c of ctrls) {
    c.updateMatrixWorld(true); _rotMat.identity().extractRotation(c.matrixWorld);
    raycaster.ray.origin.setFromMatrixPosition(c.matrixWorld); raycaster.ray.direction.set(0, 0, -1).applyMatrix4(_rotMat).normalize();
    const hits = raycaster.intersectObject(vrScreen, false);
    if (hits.length && hits[0].uv) {
      c.userData.ln.scale.z = hits[0].distance;
      if (!any) { any = true; reticle.visible = true; reticle.position.copy(hits[0].point); if (hits[0].face) { _v3.copy(hits[0].face.normal).transformDirection(vrScreen.matrixWorld).normalize(); reticle.lookAt(_v3b.copy(hits[0].point).add(_v3)); } }
      const cx = hits[0].uv.x * CW, cy = (1 - hits[0].uv.y) * CH, f = vrConsole.buttons.find((b) => cx >= b.x && cx <= b.x + b.w && cy >= b.y && cy <= b.y + b.h)?.id || null;
      c.userData.hit = f; if (f) hov = f;
    } else { c.userData.ln.scale.z = 2.8; c.userData.hit = null; }
  }
  if (!any) reticle.visible = false; if (hov !== vrConsole.hover) { vrConsole.hover = hov; drawVRConsole(); }
}

// Universal Domyos BLE (FTMS 0x1826 + Legacy 0xfff0) & Throttled Adaptive Pace
let bleProto = null, ftmsCtrl = null, domWrite = null, domKeep = null, hostPeer = null, hostConn = null, hostTimer = null, clientPeer = null, clientConn = null;
const domPkt = (b) => { const a = new Uint8Array(20); b.forEach((v, i) => i < 19 && (a[i] = v)); a[19] = a.slice(0, 19).reduce((s, x) => s + x, 0) & 0xff; return a; };
const writeBle = async (ch, d) => { if (!ch) return; try { ch.properties.writeWithoutResponse ? await ch.writeValueWithoutResponse(d) : await ch.writeValue(d); } catch (_) {} };
async function connectBLE() {
  if (!navigator.bluetooth) { showToast('Web Bluetooth unavailable'); return; }
  try {
    const dev = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: [0x1826, 0xfff0] });
    state.modelName = dev.name || 'Domyos'; const srv = await dev.gatt.connect();
    try {
      const f = await srv.getPrimaryService(0x1826); bleProto = 'ftms';
      try { const sr = await (await f.getCharacteristic(0x2AD4)).readValue(); state.hwMinSpeed = sr.getUint16(0, true) * 0.01; state.hwMaxSpeed = sr.getUint16(2, true) * 0.01; } catch (_) {}
      try { const ir = await (await f.getCharacteristic(0x2AD5)).readValue(); state.hwMinIncline = ir.getInt16(0, true) * 0.1; state.hwMaxIncline = ir.getInt16(2, true) * 0.1; } catch (_) {}
      const td = await f.getCharacteristic(0x2ACD); await td.startNotifications();
      td.addEventListener('characteristicvaluechanged', (e) => { const dv = e.target.value, fl = dv.getUint16(0, true); state.actualSpeedKmh = dv.getUint16(2, true) * 0.01; let o = 4 + (fl & 2 ? 2 : 0) + (fl & 4 ? 3 : 0); if (fl & 8 && o + 2 <= dv.byteLength) state.actualInclinePct = dv.getInt16(o, true) * 0.1; if (state.actualSpeedKmh > 0.05) state.beltStarted = true; });
      try { ftmsCtrl = await f.getCharacteristic(0x2AD9); await writeBle(ftmsCtrl, new Uint8Array([0x00])); } catch (_) {}
    } catch (_) {
      const s = await srv.getPrimaryService(0xfff0); bleProto = 'domyos';
      const n = await s.getCharacteristic(0xfff1); domWrite = await s.getCharacteristic(0xfff2); await n.startNotifications();
      n.addEventListener('characteristicvaluechanged', (e) => { const b = new Uint8Array(e.target.value.buffer); if (b[0] === 0xF0 && (b[1] === 0xBC || b[1] === 0xB8)) { state.actualSpeedKmh = ((b[6] << 8) | b[7]) / 10; state.actualInclinePct = b[2] >= 100 ? (b[2] - 100) * 0.5 : b[2] * 0.5; if (state.actualSpeedKmh > 0.05) state.beltStarted = true; } });
      await writeBle(domWrite, domPkt([0xF0, 0xA3, 0x93, 0])); clearInterval(domKeep); domKeep = setInterval(() => writeBle(domWrite, domPkt([0xF0, 0xAC, 0x9C, 0])), 1000);
    }
    state.source = 'ble'; updateConnUI(); showToast(`BLE Connected: ${state.modelName}`);
  } catch (_) { showToast('BLE cancelled'); }
}
async function sendCmd(sp, inc, estop = false) {
  const s = estop ? 0 : clamp(sp, state.hwMinSpeed, state.hwMaxSpeed), i = estop ? 0 : clamp(inc, state.hwMinIncline, state.hwMaxIncline);
  if (bleProto === 'ftms' && ftmsCtrl) { if (estop) return writeBle(ftmsCtrl, new Uint8Array([0x08, 0x01])); const sv = Math.round(s * 100), iv = Math.round(i * 10); await writeBle(ftmsCtrl, new Uint8Array([0x02, sv & 255, sv >> 8])); await writeBle(ftmsCtrl, new Uint8Array([0x03, iv & 255, iv >> 8])); }
  else if (bleProto === 'domyos' && domWrite) { if (estop) return writeBle(domWrite, domPkt([0xF0, 0xAD, 0, 0, 0, 0])); const s10 = Math.round(s * 10); await writeBle(domWrite, domPkt([0xF0, 0xAD, Math.round(i * 2) + 100, s10 >> 8, s10 & 255])); }
}
function changeLevel(d) { state.level = clamp(state.level + d, 1, 12); document.getElementById('host-level-val').textContent = `Level ${state.level}`; if (clientConn?.open) clientConn.send({ type: 'level', level: state.level }); drawVRConsole(); }
function triggerEStop() { state.demoMode = false; state.beltStarted = false; state.actualSpeedKmh = state.actualInclinePct = 0; sendCmd(0, 0, true); clientConn?.open && clientConn.send({ type: 'estop' }); document.getElementById('btn-demo').classList.remove('active'); drawVRConsole(); showToast('🛑 STOP 0%'); }

// PeerJS Bridge
function startHost() {
  document.getElementById('modal-host').classList.add('open'); if (hostPeer || typeof Peer === 'undefined') return;
  const code = String(Math.floor(1000 + Math.random() * 9000)); state.roomCode = code; document.getElementById('host-room-code').textContent = code;
  hostPeer = new Peer(PEER_PREFIX + code);
  hostPeer.on('open', () => { document.getElementById('host-peer-status').textContent = 'Waiting for Quest 3...'; });
  hostPeer.on('connection', (conn) => {
    hostConn = conn; state.hostConnectedToVR = true; document.getElementById('host-peer-status').textContent = 'VR Linked!'; document.getElementById('host-peer-status').classList.add('ok');
    conn.on('data', (m) => { if (m?.type === 'estop') triggerEStop(); else if (m?.type === 'level') state.level = clamp(m.level, 1, 12); else if (m?.type === 'cmd') { document.getElementById('host-vr-cmd').textContent = `VR: ${Number(m.speed).toFixed(1)} km/h | ${Number(m.incline).toFixed(1)}%`; if (bleProto) sendCmd(m.speed, m.incline); else if (document.getElementById('chk-host-sim').checked) { state.actualSpeedKmh = m.speed; state.actualInclinePct = m.incline; } } });
    clearInterval(hostTimer); hostTimer = setInterval(() => conn.open && conn.send({ type: 'telemetry', speed: state.actualSpeedKmh, incline: state.actualInclinePct, hwMaxSpeed: state.hwMaxSpeed, hwMaxIncline: state.hwMaxIncline, modelName: state.modelName, beltStarted: state.beltStarted }), 200);
  });
}
function connectClient(code) {
  if (!/^\d{4}$/.test(code) || typeof Peer === 'undefined') return;
  clientPeer?.destroy(); clientPeer = new Peer();
  clientPeer.on('open', () => {
    clientConn = clientPeer.connect(PEER_PREFIX + code, { reliable: true });
    clientConn.on('open', () => { state.clientConnectedToHost = true; state.source = 'bridge-client'; updateConnUI(); document.getElementById('modal-client').classList.remove('open'); showToast(`Linked #${code}`); });
    clientConn.on('data', (m) => { if (m?.type === 'telemetry') { state.actualSpeedKmh = +m.speed || 0; state.actualInclinePct = +m.incline || 0; state.beltStarted = !!m.beltStarted || state.actualSpeedKmh > 0.05; state.modelName = m.modelName || 'Bridge'; } });
  });
}

// Audio
let audioCtx = null, ambGain = null, ambSrc = null, playlist = [], trackIdx = 0; const musicAudio = new Audio(); musicAudio.volume = 0.55;
function initAudio() { if (audioCtx) return; audioCtx = new (window.AudioContext || window.webkitAudioContext)(); ambGain = audioCtx.createGain(); ambGain.gain.value = 0.1; ambGain.connect(audioCtx.destination); updateAmbience(WORLD_DEFS[state.worldIdx].sound); }
function updateAmbience(k) {
  if (!audioCtx || !ambGain) return; try { ambSrc?.stop(); } catch (_) {}
  const buf = audioCtx.createBuffer(1, audioCtx.sampleRate * 2, audioCtx.sampleRate), d = buf.getChannelData(0); let l = 0;
  for (let i = 0; i < d.length; i++) { l = (l + 0.025 * (Math.random() * 2 - 1)) / 1.025; d[i] = l * 3 * (k === 'ocean' ? 0.5 + 0.5 * Math.sin(i / audioCtx.sampleRate * 0.8) : 1); }
  const s = audioCtx.createBufferSource(); s.buffer = buf; s.loop = true; const f = audioCtx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = k === 'space' ? 190 : 380; s.connect(f); f.connect(ambGain); s.start(); ambSrc = s;
}
function playTrack(i) { if (!playlist.length) return; trackIdx = (i + playlist.length) % playlist.length; musicAudio.src = playlist[trackIdx].url; musicAudio.play().catch(() => {}); document.getElementById('track-name').textContent = playlist[trackIdx].name; document.getElementById('btn-play-track').textContent = '⏸'; }

// Quality presets, UI bindings & Main Loop
function applyQuality(q) {
  state.quality = q;
  if (q === 'quest') { renderer.setPixelRatio(1); sunLight.shadow.mapSize.set(512, 512); bloomPass.enabled = false; state.bloomEnabled = false; }
  else if (q === 'high') { renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5)); sunLight.shadow.mapSize.set(1024, 1024); bloomPass.enabled = true; bloomPass.strength = 0.28; state.bloomEnabled = true; }
  else { renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); sunLight.shadow.mapSize.set(2048, 2048); bloomPass.enabled = true; bloomPass.strength = 0.42; state.bloomEnabled = true; }
  document.getElementById('btn-bloom').classList.toggle('active', state.bloomEnabled);
  sunLight.shadow.map?.dispose(); sunLight.shadow.map = null;
}
function updateConnUI() {
  document.getElementById('conn-dot').classList.toggle('live', state.source !== 'idle');
  document.getElementById('conn-status').textContent = state.source === 'ble' ? `BLE — ${state.modelName}` : state.source === 'bridge-client' ? `Phone Bridge — ${state.modelName}` : state.source === 'demo' ? 'Demo Mode — Active' : 'Idle — Ready';
  document.getElementById('host-ble-status').textContent = bleProto ? `BLE: ${state.modelName}` : 'Treadmill: Disconnected';
}
function toggleDemo() { initAudio(); state.demoMode = !state.demoMode; state.source = state.demoMode ? 'demo' : 'idle'; state.beltStarted = state.demoMode; if (!state.demoMode) state.actualSpeedKmh = 0; document.getElementById('btn-demo').classList.toggle('active', state.demoMode); updateConnUI(); drawVRConsole(); }
function togglePassthrough() { state.passthrough = !state.passthrough; worldGroup.visible = skyGroup.visible = !state.passthrough; renderer.setClearAlpha(state.passthrough ? 0 : 1); document.getElementById('btn-passthrough').classList.toggle('active', state.passthrough); drawVRConsole(); }

const strip = document.getElementById('world-strip'); WORLD_DEFS.forEach((w, i) => { const b = document.createElement('button'); b.className = 'world-btn'; b.textContent = `${w.icon} ${w.name}`; b.onclick = () => { initAudio(); loadWorld(i); }; strip.appendChild(b); });
const kp = document.getElementById('client-keypad'); ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'CLR', '0', '⌫'].forEach((l) => { const b = document.createElement('button'); b.textContent = l; b.onclick = () => { state.clientInputCode = l === 'CLR' ? '' : (l === '⌫' ? state.clientInputCode.slice(0, -1) : (state.clientInputCode + l).slice(0, 4)); document.getElementById('client-code-display').textContent = state.clientInputCode.padEnd(4, '•'); }; kp.appendChild(b); });
document.getElementById('btn-host-bridge').onclick = () => { initAudio(); startHost(); };
document.getElementById('btn-close-host').onclick = () => document.getElementById('modal-host').classList.remove('open');
document.getElementById('btn-host-ble').onclick = connectBLE; document.getElementById('btn-host-estop').onclick = triggerEStop;
document.getElementById('btn-host-lvl-down').onclick = () => changeLevel(-1); document.getElementById('btn-host-lvl-up').onclick = () => changeLevel(1);
document.getElementById('sim-speed').oninput = (e) => { const v = +e.target.value; document.getElementById('sim-speed-val').textContent = `${v.toFixed(1)} km/h`; if (document.getElementById('chk-host-sim').checked) { state.actualSpeedKmh = v; if (v > 0.05) state.beltStarted = true; } };
document.getElementById('sim-incline').oninput = (e) => { const v = +e.target.value; document.getElementById('sim-incline-val').textContent = `${v.toFixed(1)} %`; if (document.getElementById('chk-host-sim').checked) state.actualInclinePct = v; };
document.getElementById('btn-link-phone').onclick = () => { initAudio(); document.getElementById('modal-client').classList.add('open'); };
document.getElementById('btn-close-client').onclick = () => document.getElementById('modal-client').classList.remove('open');
document.getElementById('btn-client-connect').onclick = () => connectClient(state.clientInputCode);
document.getElementById('btn-client-disconnect').onclick = () => { clientConn?.close(); clientPeer?.destroy(); state.clientConnectedToHost = false; state.source = 'idle'; updateConnUI(); };
document.getElementById('btn-ble-direct').onclick = () => { initAudio(); connectBLE(); };
document.getElementById('btn-enter-vr').onclick = async () => { initAudio(); if (!navigator.xr) return showToast('WebXR unavailable'); const s = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'hand-tracking'] }); await renderer.xr.setSession(s); vrConsole.group.visible = true; drawVRConsole(); s.addEventListener('end', () => vrConsole.group.visible = false); };
document.getElementById('btn-passthrough').onclick = togglePassthrough; document.getElementById('btn-estop').onclick = triggerEStop;
document.getElementById('btn-lvl-down').onclick = () => changeLevel(-1); document.getElementById('btn-lvl-up').onclick = () => changeLevel(1);
document.getElementById('btn-demo').onclick = toggleDemo;
document.getElementById('sel-quality').onchange = (e) => applyQuality(e.target.value);
document.getElementById('btn-bloom').onclick = () => { state.bloomEnabled = !state.bloomEnabled; bloomPass.enabled = state.bloomEnabled; document.getElementById('btn-bloom').classList.toggle('active', state.bloomEnabled); };
document.getElementById('btn-hide-hud').onclick = document.getElementById('btn-show-hud').onclick = () => { state.hudHidden = !state.hudHidden; document.getElementById('hud').classList.toggle('hidden-dock', state.hudHidden); };
window.addEventListener('keydown', (e) => { if (e.key === 'h' || e.key === 'H') document.getElementById('btn-hide-hud').click(); });
document.getElementById('audio-files').onchange = (e) => { initAudio(); const f = Array.from(e.target.files || []); if (!f.length) return; playlist = f.map((x) => ({ name: x.name, url: URL.createObjectURL(x) })); playTrack(0); };
document.getElementById('btn-play-track').onclick = () => { initAudio(); if (!playlist.length) return; if (musicAudio.paused) { musicAudio.play().catch(() => {}); document.getElementById('btn-play-track').textContent = '⏸'; } else { musicAudio.pause(); document.getElementById('btn-play-track').textContent = '▶'; } };
document.getElementById('btn-prev-track').onclick = () => playTrack(trackIdx - 1); document.getElementById('btn-next-track').onclick = () => playTrack(trackIdx + 1);
document.getElementById('vol-music').oninput = (e) => musicAudio.volume = +e.target.value;
document.getElementById('vol-amb').oninput = (e) => { initAudio(); if (ambGain) ambGain.gain.value = +e.target.value * 0.25; };
musicAudio.addEventListener('ended', () => playTrack(trackIdx + 1));
window.addEventListener('resize', () => { camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); renderer.setSize(innerWidth, innerHeight); composer.setSize(innerWidth, innerHeight); bloomPass.setSize(innerWidth, innerHeight); });

let lastTs = performance.now(), uiAcc = 0, vrAcc = 0;
applyQuality('high'); loadWorld(0);
renderer.setAnimationLoop((ts) => {
  const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) * 0.001)), t = ts * 0.001; lastTs = ts;
  const slope = worldSlopePct(state.worldIdx, playerRig.position.z); state.terrainSlopePct = slope;
  state.targetSpeedKmh = Math.round(clamp(5 + (state.level - 1) - slope * 0.14, state.hwMinSpeed, state.hwMaxSpeed) * 10) / 10;
  state.targetInclinePct = Math.round(clamp((state.level - 1) * 0.5 + Math.max(0, slope * 1.15), state.hwMinIncline, state.hwMaxIncline) * 2) / 2;
  if (state.demoMode) { state.actualSpeedKmh = lerp(state.actualSpeedKmh, state.targetSpeedKmh, dt * 1.5); state.actualInclinePct = lerp(state.actualInclinePct, state.targetInclinePct, dt * 1.2); }
  const mps = state.actualSpeedKmh / 3.6; if (mps > 0.01) { state.distMeters += mps * dt; state.distanceKm = state.distMeters * 0.001; state.elapsedSec += dt; state.calories += mps * dt * 0.072; }
  const nz = -state.distMeters, nx = trailOffsetX(state.worldIdx, nz); state.currentElev = lerp(state.currentElev, worldElevation(state.worldIdx, nz), clamp(dt * 8, 0, 1));
  playerRig.position.set(nx, state.currentElev, nz); skyGroup.position.set(nx, 0, nz);
  sunLight.position.set(nx + sunOffset.x, state.currentElev + sunOffset.y, nz + sunOffset.z); sunLight.target.position.set(nx, state.currentElev, nz - 14); sunLight.target.updateMatrixWorld();
  if (!renderer.xr.isPresenting) { camera.position.set(0, 1.62 + (mps > 0.2 ? Math.sin(t * (5.2 + mps * 0.8)) * 0.045 : 0), 0); camera.rotation.set(-0.04, Math.sin(t * 0.14) * 0.025, 0); } else updateXR();
  for (let i = 0; i < chunks.length; i++) if (chunks[i].position.z > nz + CHUNK_LEN * 1.15) chunks[i].position.z -= CHUNK_COUNT * CHUNK_LEN;
  for (let i = 0; i < dynamicUpdates.length; i++) dynamicUpdates[i](dt, t);
  if (state.beltStarted && ts - state.lastCmdTimeMs >= CMD_THROTTLE_MS && (Math.abs(state.targetSpeedKmh - state.lastSentSpeed) >= SPEED_DELTA_MIN || Math.abs(state.targetInclinePct - state.lastSentIncline) >= INCLINE_DELTA_MIN)) {
    state.lastCmdTimeMs = ts; state.lastSentSpeed = state.targetSpeedKmh; state.lastSentIncline = state.targetInclinePct;
    if (state.source === 'ble') sendCmd(state.targetSpeedKmh, state.targetInclinePct); else if (clientConn?.open) clientConn.send({ type: 'cmd', speed: state.targetSpeedKmh, incline: state.targetInclinePct, level: state.level });
  }
  if ((uiAcc += dt) >= 0.1) {
    uiAcc = 0; document.getElementById('hud-level').textContent = state.level; document.getElementById('hud-slope').textContent = `${slope >= 0 ? '+' : ''}${slope.toFixed(1)}`;
    document.getElementById('hud-target').textContent = state.targetSpeedKmh.toFixed(1); document.getElementById('hud-actual').textContent = state.actualSpeedKmh.toFixed(1);
    document.getElementById('hud-incline').textContent = state.actualInclinePct.toFixed(1); document.getElementById('hud-dist').textContent = state.distanceKm.toFixed(2); document.getElementById('hud-time').textContent = fmtTime(state.elapsedSec);
  }
  if (renderer.xr.isPresenting && (vrAcc += dt) >= 0.25) { vrAcc = 0; drawVRConsole(); }
  if (!renderer.xr.isPresenting && state.bloomEnabled && !state.passthrough) composer.render(); else renderer.render(scene, camera);
});