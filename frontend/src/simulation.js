// ============================================================
// Humanoid simulation stage.
//
// A third window alongside the face display and the control dashboard. The
// same tool calls that set the robot's expression and fire its physical arm
// also drive this full-body twin: it walks, squats, shakes hands and dances
// from the exact same voice conversation.
//
// It is a pure CONSUMER of the relay — nothing here talks to Ultravox. The
// display device owns the conversation and republishes what it decides.
// ============================================================

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { Humanoid } from "./humanoid.js";
import { MOTIONS, MOTION_CATEGORIES, MOTION_BY_ID, normalizeMotion } from "./motions.js";
import { EXPRESSIONS } from "./face-renderer.js";
import { relay } from "./relay.js";

const $ = (id) => document.getElementById(id);

// ============================================================
// Scene
// ============================================================
const viewport = $("viewport");

// Size from the CONTAINER, not the window: on the combined /robot page the
// viewport is one pane of a split layout, not the whole screen.
const vpSize = () => ({
  w: viewport.clientWidth || window.innerWidth,
  h: viewport.clientHeight || window.innerHeight,
});

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(vpSize().w, vpSize().h);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
viewport.appendChild(renderer.domElement);

// A light studio, to match the console around it: a black viewport inside a
// paper-white UI reads as a broken embed rather than a design choice.
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xf2f1ed);
// Fog set to the background colour makes the floor fade out instead of ending
// at a hard circular edge.
scene.fog = new THREE.Fog(0xf2f1ed, 11, 30);

const camera = new THREE.PerspectiveCamera(42, vpSize().w / vpSize().h, 0.1, 200);
camera.position.set(2.6, 1.85, 3.9);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.minDistance = 0.9;
controls.maxDistance = 16;
controls.maxPolarAngle = Math.PI * 0.495;   // never let the camera go under the floor
controls.target.set(0, 1.0, 0);

// ---------------- Lighting: soft-box studio rig ----------------
// Bright sky, warm bounce off the floor. This is what stops white shell panels
// from reading as flat grey cardboard.
scene.add(new THREE.HemisphereLight(0xffffff, 0xdedacf, 1.05));

const keyLight = new THREE.DirectionalLight(0xfff6ea, 2.0);
keyLight.position.set(4.5, 8.0, 5.5);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(2048, 2048);
keyLight.shadow.camera.near = 1;
keyLight.shadow.camera.far = 30;
keyLight.shadow.camera.left = -8;
keyLight.shadow.camera.right = 8;
keyLight.shadow.camera.top = 8;
keyLight.shadow.camera.bottom = -8;
keyLight.shadow.bias = -0.0008;
keyLight.shadow.normalBias = 0.024;
// A soft radius needs VSM; with the default map this just reads as slightly
// cheaper contact shadows, which is still the right look here.
keyLight.shadow.radius = 3;
scene.add(keyLight);

// Cool fill from the opposite side keeps the shadow side from going muddy.
const fillLight = new THREE.DirectionalLight(0xd8e6ff, 0.85);
fillLight.position.set(-6.5, 3.6, 3.0);
scene.add(fillLight);

// Faint indigo rim, echoing the UI accent, to separate the robot from the
// background without turning the scene into neon.
const rimLight = new THREE.DirectionalLight(0x8f88ff, 0.7);
rimLight.position.set(-2.5, 4.5, -6.5);
scene.add(rimLight);

// ---------------- Floor + grid ----------------
const floor = new THREE.Mesh(
  new THREE.CircleGeometry(17, 96),
  new THREE.MeshStandardMaterial({ color: 0xfaf8f4, roughness: 0.92, metalness: 0.0 })
);
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
scene.add(floor);

// Two grids: a fine one for texture, a coarse one for readable scale.
const grid = new THREE.Group();
const gridFine = new THREE.GridHelper(24, 96, 0xd9d5cb, 0xe6e3db);
gridFine.material.transparent = true;
gridFine.material.opacity = 0.55;
gridFine.position.y = 0.002;
const gridCoarse = new THREE.GridHelper(24, 12, 0xbdb8ab, 0xcdc8bb);
gridCoarse.material.transparent = true;
gridCoarse.material.opacity = 0.7;
gridCoarse.position.y = 0.003;
grid.add(gridFine, gridCoarse);
scene.add(grid);

// A ring at the origin: without a fixed landmark you cannot tell whether the
// robot is walking or the camera is drifting.
const originRing = new THREE.Mesh(
  new THREE.RingGeometry(0.52, 0.56, 96),
  new THREE.MeshBasicMaterial({ color: 0x4f46e5, transparent: true, opacity: 0.5, side: THREE.DoubleSide })
);
originRing.rotation.x = -Math.PI / 2;
originRing.position.y = 0.005;
scene.add(originRing);

// ---------------- The robot ----------------
const robot = new Humanoid({ faceSize: 384 });
scene.add(robot.root);
robot.setAwake(false);

// Footprint trail — shows where it has actually walked.
const TRAIL_MAX = 90;
const trailGeom = new THREE.BufferGeometry();
const trailPos = new Float32Array(TRAIL_MAX * 3);
trailGeom.setAttribute("position", new THREE.BufferAttribute(trailPos, 3));
trailGeom.setDrawRange(0, 0);
const trail = new THREE.Line(
  trailGeom,
  new THREE.LineBasicMaterial({ color: 0x4f46e5, transparent: true, opacity: 0.45 })
);
scene.add(trail);
let trailCount = 0;
let lastTrailPoint = new THREE.Vector2(0, 0);

function pushTrail(x, z) {
  if (lastTrailPoint.distanceTo(new THREE.Vector2(x, z)) < 0.12) return;
  lastTrailPoint.set(x, z);
  if (trailCount >= TRAIL_MAX) {
    trailPos.copyWithin(0, 3);
    trailCount = TRAIL_MAX - 1;
  }
  trailPos[trailCount * 3] = x;
  trailPos[trailCount * 3 + 1] = 0.01;
  trailPos[trailCount * 3 + 2] = z;
  trailCount++;
  trailGeom.setDrawRange(0, trailCount);
  trailGeom.attributes.position.needsUpdate = true;
  trailGeom.computeBoundingSphere();
}

// ============================================================
// Camera presets + follow
// ============================================================
const CAM_PRESETS = {
  three_quarter: { off: new THREE.Vector3(2.6, 1.85, 3.9), look: 1.00 },
  front:         { off: new THREE.Vector3(0.0, 1.55, 4.4), look: 1.00 },
  side:          { off: new THREE.Vector3(4.4, 1.55, 0.2), look: 1.00 },
  top:           { off: new THREE.Vector3(0.01, 6.6, 2.4), look: 0.60 },
  closeup:       { off: new THREE.Vector3(0.0, 1.62, 1.15), look: 1.52 },
};
let camPreset = "three_quarter";
let follow = true;

function applyPreset(name, instant = false) {
  const preset = CAM_PRESETS[name];
  if (!preset) return;
  camPreset = name;
  const base = follow ? new THREE.Vector3(robot.world.x, 0, robot.world.z) : new THREE.Vector3();
  const want = base.clone().add(preset.off);
  const target = base.clone().setY(preset.look);
  if (instant) {
    camera.position.copy(want);
    controls.target.copy(target);
  } else {
    camGoal = { pos: want, target, until: performance.now() + 900 };
  }
}
let camGoal = null;

// ============================================================
// UI wiring
// ============================================================
const els = {
  linkChip: $("linkChip"), linkLabel: $("linkLabel"),
  voiceChip: $("voiceChip"), voiceLabel: $("voiceLabel"),
  motionChip: $("motionChip"), motionLabel: $("motionLabel"),
  telPos: $("telPos"), telYaw: $("telYaw"), telExpr: $("telExpr"), telFps: $("telFps"),
  motionGrid: $("motionGrid"), exprRow: $("exprRow"),
  panel: $("panel"), lastHeard: $("lastHeard"),
};

// ---------------- Control surface ----------------
// This page is a VIEW. Every control lives on /control and arrives over the
// relay, so a wall-mounted display can't be poked by a passer-by and there is
// exactly one place to look for "what can drive the robot".
//
// The buttons are still supported if a page happens to include them, which is
// what keeps a one-off debug layout possible without a second code path.
const motionButtons = new Map();
const exprButtons = new Map();

if (els.motionGrid) {
  for (const cat of MOTION_CATEGORIES) {
    const inCat = MOTIONS.filter((m) => m.cat === cat.id);
    if (!inCat.length) continue;
    const label = document.createElement("div");
    label.className = "cat-label";
    label.textContent = cat.label;
    label.dataset.cat = cat.id;
    els.motionGrid.appendChild(label);

    const gridEl = document.createElement("div");
    gridEl.className = "motion-grid";
    gridEl.dataset.cat = cat.id;
    for (const m of inCat) {
      const b = document.createElement("button");
      b.className = "m-btn";
      b.dataset.motion = m.id;
      b.title = m.desc;
      b.innerHTML = `<span class="em"></span><span class="tx"></span>`;
      b.querySelector(".em").textContent = m.emoji;
      b.querySelector(".tx").textContent = m.label;
      if (m.loop) {
        const l = document.createElement("span");
        l.className = "loopmark";
        l.textContent = "∞";
        b.appendChild(l);
      }
      b.addEventListener("click", () => {
        playMotion(m.id);
        relay.publish("motion", { motion: m.id, source: "sim" });
      });
      gridEl.appendChild(b);
      motionButtons.set(m.id, b);
    }
    els.motionGrid.appendChild(gridEl);
  }
}

if (els.exprRow) {
  for (const e of EXPRESSIONS) {
    const b = document.createElement("button");
    b.className = "e-btn";
    b.textContent = e;
    b.addEventListener("click", () => {
      setExpression(e);
      relay.publish("expression", { emotion: e, source: "sim" });
    });
    els.exprRow.appendChild(b);
    exprButtons.set(e, b);
  }
}

$("motionSearch")?.addEventListener("input", (ev) => {
  const q = ev.target.value.trim().toLowerCase();
  for (const [id, btn] of motionButtons) {
    const m = MOTION_BY_ID[id];
    const hit = !q || id.includes(q) || m.label.toLowerCase().includes(q) || m.desc.toLowerCase().includes(q);
    btn.style.display = hit ? "" : "none";
  }
  for (const cat of MOTION_CATEGORIES) {
    const gridEl = els.motionGrid?.querySelector(`.motion-grid[data-cat="${cat.id}"]`);
    const labelEl = els.motionGrid?.querySelector(`.cat-label[data-cat="${cat.id}"]`);
    if (!gridEl || !labelEl) continue;
    const any = [...gridEl.children].some((c) => c.style.display !== "none");
    gridEl.style.display = any ? "" : "none";
    labelEl.style.display = any ? "" : "none";
  }
});

$("stopBtn")?.addEventListener("click", () => {
  robot.stop();
  setMotionLabel("stand");
  relay.publish("motion", { motion: "stand", source: "sim" });
});

document.querySelectorAll(".seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    applyPreset(btn.dataset.cam);
  });
});

// ---- camera + stage state, settable locally or from the dashboard ----
function setFollow(on) {
  follow = !!on;
  $("followBtn")?.setAttribute("aria-pressed", String(follow));
  if (follow) applyPreset(camPreset);
}
function setGrid(on) {
  grid.visible = !!on;
  originRing.visible = !!on;
  trail.visible = !!on;
  $("gridBtn")?.setAttribute("aria-pressed", String(!!on));
}
function recenter() {
  robot.resetWorld();
  trailCount = 0;
  trailGeom.setDrawRange(0, 0);
  applyPreset(camPreset, true);
}

$("followBtn")?.addEventListener("click", () => setFollow(!follow));
$("gridBtn")?.addEventListener("click", () => setGrid(!grid.visible));
$("recenterBtn")?.addEventListener("click", recenter);

const panelBtn = $("panelBtn");
panelBtn?.addEventListener("click", () => {
  const collapsed = els.panel?.classList.toggle("collapsed");
  panelBtn.setAttribute("aria-pressed", String(!collapsed));
});

// ---- the dashboard's view controls ----
relay.on("sim_view", (p) => {
  if (!p?.preset || !CAM_PRESETS[p.preset]) return;
  applyPreset(p.preset);
  document.querySelectorAll(".seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.cam === p.preset);
  });
});
relay.on("sim_follow", (p) => setFollow(p?.on));
relay.on("sim_grid", (p) => setGrid(p?.on));
relay.on("sim_recenter", () => recenter());

// ============================================================
// State the relay drives
// ============================================================
function setMotionLabel(id) {
  els.motionLabel.textContent = id;
  for (const [mid, btn] of motionButtons) btn.classList.toggle("active", mid === id);
}

function playMotion(rawId) {
  const id = normalizeMotion(rawId);
  if (!id) return false;
  if (id === "stand") robot.stop(); else robot.play(id);
  setMotionLabel(id);
  return true;
}

function setExpression(e) {
  robot.setExpression(e);
  els.telExpr.textContent = e;
  for (const [name, btn] of exprButtons) btn.classList.toggle("active", name === e);
}

robot.onMotionEnd = (id) => {
  // A one-shot that has relaxed back to idle should not stay highlighted.
  if (!MOTION_BY_ID[id]?.loop) setMotionLabel(robot.currentMotion);
};

function setVoice(stateName, label) {
  els.voiceChip.dataset.state = stateName;
  els.voiceLabel.textContent = label;
}

// ---------------- Relay ----------------
relay.on("open", () => {
  els.linkChip.dataset.state = "online";
  els.linkLabel.textContent = "Link online";
});

relay.on("motion", (p) => {
  if (p?.source === "sim") return;          // don't echo our own button presses
  if (p?.motion) playMotion(p.motion);
});

relay.on("expression", (p) => {
  if (p?.emotion) setExpression(p.emotion);
});

relay.on("speaking", (p) => {
  robot.setSpeaking(!!p?.speaking, Number(p?.level) || 0);
  if (p?.speaking) setVoice("speaking", "Speaking");
  else if (robot.awake) setVoice("listening", "Listening");
  else setVoice("idle", "Idle");
});

relay.on("status", (p) => {
  const st = p?.state;
  const awake = st === "online" || st === "connecting";
  robot.setAwake(awake);
  if (st === "online") setVoice("listening", "Listening");
  else if (st === "connecting") setVoice("idle", "Waking up…");
  else if (st === "error") setVoice("error", p.detail || "Error");
  else setVoice("idle", "Powered off");

  // Power Off means the whole robot stops, not just the voice: a humanoid still
  // jogging on the spot after shutdown is worse than no animation at all.
  if (!awake) {
    robot.setSpeaking(false, 0);
    robot.stop();
    setMotionLabel("stand");
  }
});

relay.on("transcript", (p) => {
  if (p?.role !== "user" || !p.text) return;
  els.lastHeard.textContent = `heard: “${p.text}”`;
  els.lastHeard.classList.add("show");
});

relay.connect();

// The display device may already be online and mid-conversation when this
// window opens; ask it to re-announce rather than sitting here showing "idle".
relay.on("open", () => relay.publish("sim_hello", {}));

// ============================================================
// Render loop
// ============================================================
let prev = performance.now();
let fpsAccum = 0, fpsFrames = 0;

function frame(now) {
  const dt = (now - prev) / 1000;
  prev = now;

  robot.update(dt);
  pushTrail(robot.world.x, robot.world.z);

  // Camera: glide to a preset, then track the robot if follow is on.
  if (camGoal) {
    const k = 1 - Math.exp(-dt * 5);
    camera.position.lerp(camGoal.pos, k);
    controls.target.lerp(camGoal.target, k);
    if (now > camGoal.until) camGoal = null;
  } else if (follow) {
    const preset = CAM_PRESETS[camPreset];
    const want = new THREE.Vector3(robot.world.x, preset.look, robot.world.z);
    // Follow the target only; leave the orbit offset the user has dragged to.
    const k = 1 - Math.exp(-dt * 2.6);
    const delta = want.clone().sub(controls.target).multiplyScalar(k);
    controls.target.add(delta);
    camera.position.add(delta);
  }

  controls.update();
  renderer.render(scene, camera);

  els.telPos.textContent = `${robot.world.x.toFixed(2)}, ${robot.world.z.toFixed(2)} m`;
  els.telYaw.textContent = `${Math.round(((robot.world.yaw * 180) / Math.PI) % 360)}°`;

  fpsAccum += dt; fpsFrames++;
  if (fpsAccum >= 0.5) {
    els.telFps.textContent = String(Math.round(fpsFrames / fpsAccum));
    fpsAccum = 0; fpsFrames = 0;
  }

  requestAnimationFrame(frame);
}

function fitViewport() {
  const { w, h } = vpSize();
  if (w < 2 || h < 2) return;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
}
window.addEventListener("resize", fitViewport);
// A window resize is not the only way this pane changes size — collapsing the
// motion panel on the combined page resizes it without any window event.
new ResizeObserver(fitViewport).observe(viewport);


setExpression("neutral");
setMotionLabel("stand");
applyPreset("three_quarter", true);
requestAnimationFrame(frame);
