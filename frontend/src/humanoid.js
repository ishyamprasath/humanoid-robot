// ============================================================
// 3D humanoid robot — rig + procedural motion engine.
//
// A full biped: head (running the same LED face as the physical display),
// neck, chest, spine, pelvis, two arms (shoulder/elbow/wrist/hand with
// articulated fingers) and two legs (hip/knee/ankle/foot).
//
// Everything is driven by a flat pose dictionary of joint angles. Motions are
// pure functions of time that write into that dictionary, so they compose,
// blend, and can be swapped mid-flight without any state to unwind.
//
// Angle conventions (robot faces +Z, +X is its LEFT, +Y is up):
//   *X  pitch — POSITIVE swings the limb FORWARD (+Z)
//   *Y  yaw   — POSITIVE turns toward the robot's left
//   *Z  roll  — POSITIVE abducts AWAY from the body midline (side-mirrored)
//   elb / kne — POSITIVE is flexion (elbow toward face, heel toward glute)
// Sticking to "positive = the natural direction" keeps every motion below
// readable without a mental sign table.
// ============================================================

import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { LedFace } from "./face-renderer.js";
import { MOTION_BY_ID } from "./motions.js";

// ---------------- Skeleton dimensions (metres) ----------------
const D = {
  thigh: 0.43, shin: 0.40, ankleY: 0.075,
  hipHalfW: 0.105, hipDrop: 0.04,
  pelvisH: 0.15, spineH: 0.13, chestH: 0.30,
  // The head is deliberately oversized relative to a human: it IS the robot's
  // display, and at anatomical proportions the LED face was too small to read
  // in the simulator. Bigger head + bigger screen, which also gives the robot a
  // friendlier, more toy-like silhouette.
  neckH: 0.10, headH: 0.40,
  shoulderHalfW: 0.205, shoulderY: 0.21,
  upperArm: 0.29, foreArm: 0.26, hand: 0.13,
  footLen: 0.27, footH: 0.06,
};

// Hip-joint height when standing perfectly straight; every motion is grounded
// relative to this by the leg solver in `Humanoid.#ground`.
const STAND_HIP_Y = D.ankleY + D.shin + D.thigh;

// ---------------- Pose dictionary ----------------
export const POSE_KEYS = [
  "rootY", "rootPitch", "rootRoll", "rootYawOff",
  "pelvisX", "pelvisY", "pelvisZ",
  "spineX", "spineY", "spineZ",
  "chestX", "chestY", "chestZ",
  "neckX", "neckY", "neckZ",
  "headX", "headY", "headZ",
  "shoLX", "shoLY", "shoLZ", "elbL", "wriLX", "wriLZ", "gripL",
  "shoRX", "shoRY", "shoRZ", "elbR", "wriRX", "wriRZ", "gripR",
  "hipLX", "hipLY", "hipLZ", "kneL", "ankLX", "ankLZ",
  "hipRX", "hipRY", "hipRZ", "kneR", "ankRX", "ankRZ",
];

export function restPose() {
  const p = {};
  for (const k of POSE_KEYS) p[k] = 0;
  // A dead-straight robot reads as a mannequin; a few degrees everywhere makes
  // it look like it's holding itself up.
  p.shoLZ = 0.12; p.shoRZ = 0.12;
  p.elbL = 0.20; p.elbR = 0.20;
  p.kneL = 0.05; p.kneR = 0.05;
  return p;
}

// ---------------- Math helpers ----------------
const _scratch = new THREE.Vector3();   // reused by the grounding solver
const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => { const x = clamp(t, 0, 1); return x * x * (3 - 2 * x); };
/** Normalised progress through the window [a,b] of a 0..1 timeline. */
const seg = (t, a, b) => clamp((t - a) / Math.max(1e-6, b - a), 0, 1);
/** 0 → 1 → 0 across the window [a,b]; a single smooth "beat". */
const beat = (t, a, b) => { const x = seg(t, a, b); return Math.sin(x * Math.PI); };
/** Signed shortest angular distance, for wrapping gait phases. */
const wrap = (x) => { let v = (x + Math.PI) % TAU; if (v < 0) v += TAU; return v - Math.PI; };
/** Gaussian bump on a circular phase — the building block of the gait curves. */
const bump = (theta, center, width) => Math.exp(-((wrap(theta - center) / width) ** 2));

// ============================================================
// Mesh construction
// ============================================================
function makeMaterials() {
  return {
    // Glossy off-white composite. Physical material for the clearcoat, which is
    // what makes moulded plastic read as a product rather than as flat paint.
    shell: new THREE.MeshPhysicalMaterial({
      color: 0xf6f5f2, metalness: 0.04, roughness: 0.32,
      clearcoat: 0.9, clearcoatRoughness: 0.22,
    }),
    // Graphite for the under-structure: neck, spine, bezel, finger segments.
    shellDark: new THREE.MeshPhysicalMaterial({
      color: 0x33363d, metalness: 0.35, roughness: 0.42, clearcoat: 0.4,
    }),
    // Machined aluminium at the joints, so the articulation reads as mechanism.
    joint: new THREE.MeshStandardMaterial({ color: 0x9aa0a8, metalness: 0.92, roughness: 0.28 }),
    // The one accent, matched to the UI's indigo. Emissive so it still glows
    // against a bright floor without lighting the whole scene purple.
    accent: new THREE.MeshStandardMaterial({
      color: 0x2a2678, emissive: 0x5b53f0, emissiveIntensity: 1.4,
      metalness: 0.4, roughness: 0.28,
    }),
    rubber: new THREE.MeshStandardMaterial({ color: 0x2c2e33, metalness: 0.05, roughness: 0.95 }),
  };
}

function rbox(w, h, d, r, mat) {
  const m = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 4, Math.min(r, Math.min(w, h, d) / 2 - 1e-3)), mat);
  m.castShadow = true; m.receiveShadow = true;
  return m;
}
function capsule(radius, length, mat) {
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(radius, length, 6, 16), mat);
  m.castShadow = true; m.receiveShadow = true;
  return m;
}
function ball(radius, mat) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(radius, 20, 16), mat);
  m.castShadow = true; m.receiveShadow = true;
  return m;
}
function grp(x = 0, y = 0, z = 0) {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  return g;
}

/**
 * Build one arm. `side` is +1 for the robot's LEFT (+X), -1 for its RIGHT.
 * Returns the joint groups the animator writes rotations into.
 */
function buildArm(side, M) {
  const shoulder = grp(side * D.shoulderHalfW, D.shoulderY, 0);
  shoulder.add(ball(0.078, M.joint));
  const pauldron = rbox(0.11, 0.11, 0.14, 0.045, M.shell);
  pauldron.position.set(side * 0.02, 0.02, 0);
  shoulder.add(pauldron);

  // Upper arm hangs down -Y from the shoulder pivot.
  const upper = grp(0, 0, 0);
  const upperMesh = capsule(0.052, D.upperArm - 0.104, M.shell);
  upperMesh.position.y = -D.upperArm / 2;
  upper.add(upperMesh);
  const bicepBand = rbox(0.105, 0.03, 0.105, 0.012, M.accent);
  bicepBand.position.y = -D.upperArm * 0.34;
  upper.add(bicepBand);
  shoulder.add(upper);

  const elbow = grp(0, -D.upperArm, 0);
  elbow.add(ball(0.052, M.joint));
  upper.add(elbow);

  const fore = grp(0, 0, 0);
  const foreMesh = capsule(0.044, D.foreArm - 0.088, M.shell);
  foreMesh.position.y = -D.foreArm / 2;
  fore.add(foreMesh);
  elbow.add(fore);

  const wrist = grp(0, -D.foreArm, 0);
  wrist.add(ball(0.04, M.joint));
  fore.add(wrist);

  // Hand: palm + four fingers + an opposed thumb, all curling with `grip`.
  const hand = grp(0, 0, 0);
  const palm = rbox(0.085, 0.10, 0.045, 0.018, M.shell);
  palm.position.y = -0.05;
  hand.add(palm);

  const fingers = [];
  for (let i = 0; i < 4; i++) {
    const knuckle = grp(-0.030 + i * 0.020, -0.098, 0);
    const seg1 = rbox(0.017, 0.045, 0.020, 0.007, M.shellDark);
    seg1.position.y = -0.0225;
    knuckle.add(seg1);
    const mid = grp(0, -0.045, 0);
    const seg2 = rbox(0.016, 0.038, 0.019, 0.007, M.shellDark);
    seg2.position.y = -0.019;
    mid.add(seg2);
    knuckle.add(mid);
    hand.add(knuckle);
    fingers.push({ knuckle, mid });
  }
  const thumb = grp(side * 0.042, -0.055, 0.012);
  const thumbSeg = rbox(0.019, 0.042, 0.022, 0.008, M.shellDark);
  thumbSeg.position.y = -0.021;
  thumb.add(thumbSeg);
  thumb.rotation.z = -side * 0.7;
  hand.add(thumb);
  wrist.add(hand);

  return { shoulder, upper, elbow, fore, wrist, hand, fingers, thumb };
}

/** Build one leg. `side` is +1 for the robot's LEFT (+X), -1 for its RIGHT. */
function buildLeg(side, M) {
  const hip = grp(side * D.hipHalfW, -D.hipDrop, 0);
  hip.add(ball(0.082, M.joint));

  const thigh = grp(0, 0, 0);
  const thighMesh = capsule(0.076, D.thigh - 0.152, M.shell);
  thighMesh.position.y = -D.thigh / 2;
  thigh.add(thighMesh);
  hip.add(thigh);

  const knee = grp(0, -D.thigh, 0);
  knee.add(ball(0.072, M.joint));
  const kneeCap = rbox(0.105, 0.09, 0.045, 0.02, M.shell);
  kneeCap.position.z = 0.05;
  knee.add(kneeCap);
  thigh.add(knee);

  const shin = grp(0, 0, 0);
  const shinMesh = capsule(0.060, D.shin - 0.12, M.shell);
  shinMesh.position.y = -D.shin / 2;
  shin.add(shinMesh);
  const shinBand = rbox(0.11, 0.028, 0.11, 0.012, M.accent);
  shinBand.position.y = -D.shin * 0.42;
  shin.add(shinBand);
  knee.add(shin);

  const ankle = grp(0, -D.shin, 0);
  ankle.add(ball(0.05, M.joint));
  shin.add(ankle);

  const foot = grp(0, 0, 0);
  const footMesh = rbox(0.125, D.footH, D.footLen, 0.024, M.rubber);
  // Ankle sits behind the mid-foot, like a real ankle over the heel.
  footMesh.position.set(0, -D.ankleY + D.footH / 2, D.footLen * 0.18);
  foot.add(footMesh);
  // The eight corners of the sole box, in the foot mesh's own space. The
  // grounding solver transforms these to world space each frame, which is what
  // lets a plantarflexed toe at push-off plant correctly instead of scything
  // through the floor.
  footMesh.userData.corners = [];
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    footMesh.userData.corners.push(
      new THREE.Vector3(sx * 0.0625, sy * (D.footH / 2), sz * (D.footLen / 2))
    );
  }
  const toeCap = rbox(0.12, 0.035, 0.06, 0.014, M.accent);
  toeCap.position.set(0, -D.ankleY + D.footH / 2, D.footLen * 0.18 + D.footLen / 2 - 0.03);
  foot.add(toeCap);
  ankle.add(foot);

  return { hip, thigh, knee, shin, ankle, foot };
}

// ============================================================
// Humanoid — rig + animator
// ============================================================
export class Humanoid {
  constructor({ faceSize = 512, scale = 1.2 } = {}) {
    const M = this.materials = makeMaterials();

    // root → carries world position + heading
    this.root = new THREE.Group();
    // Scaled up so the head screen is legible at a normal camera distance.
    // Applied on the root, so every internal length, the gait and the grounding
    // solver all keep working in unscaled metres and only the render is bigger.
    //
    // Two things have to be corrected for this, or it looks wrong:
    //   - the grounding solver reads matrixWorld (already scaled) but writes a
    //     root-LOCAL offset, so it must divide back out;
    //   - travel speed is in unscaled m/s, so a 1.2x body covering 1.0x ground
    //     per stride would visibly skate. World motion is scaled to match.
    this.scale = scale;
    this.root.scale.setScalar(scale);
    // body → carries the whole-body pitch/roll used by lie-down, push-ups, jumps
    this.body = new THREE.Group();
    this.root.add(this.body);

    this.pelvis = grp(0, STAND_HIP_Y + D.hipDrop, 0);
    this.body.add(this.pelvis);
    const pelvisMesh = rbox(0.32, D.pelvisH, 0.21, 0.055, M.shell);
    pelvisMesh.position.y = -0.01;
    this.pelvis.add(pelvisMesh);
    const beltBand = rbox(0.33, 0.035, 0.22, 0.016, M.accent);
    beltBand.position.y = D.pelvisH / 2 - 0.015;
    this.pelvis.add(beltBand);

    this.spine = grp(0, D.pelvisH / 2 + 0.02, 0);
    this.pelvis.add(this.spine);
    const spineMesh = capsule(0.075, 0.06, M.shellDark);
    spineMesh.position.y = D.spineH / 2;
    this.spine.add(spineMesh);

    this.chest = grp(0, D.spineH, 0);
    this.spine.add(this.chest);
    const chestMesh = rbox(0.37, D.chestH, 0.235, 0.07, M.shell);
    chestMesh.position.y = D.chestH / 2 - 0.02;
    this.chest.add(chestMesh);
    // Glowing power core — also the clearest "which way is front" cue.
    const core = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.02, 28), M.accent);
    core.rotation.x = Math.PI / 2;
    core.position.set(0, D.chestH * 0.52, 0.12);
    this.chest.add(core);
    this.coreLight = new THREE.PointLight(0x6b63ff, 1.2, 1.3);
    this.coreLight.position.set(0, D.chestH * 0.52, 0.2);
    this.chest.add(this.coreLight);

    this.neck = grp(0, D.chestH - 0.06, 0);
    this.chest.add(this.neck);
    const neckMesh = capsule(0.048, 0.05, M.shellDark);
    neckMesh.position.y = D.neckH / 2;
    this.neck.add(neckMesh);

    this.head = grp(0, D.neckH, 0);
    this.neck.add(this.head);
    const skull = rbox(0.42, D.headH, 0.30, 0.07, M.shell);
    skull.position.y = D.headH / 2;
    this.head.add(skull);

    // --- The head IS the display: same LED face as the physical device ---
    this.faceCanvas = document.createElement("canvas");
    this.faceCanvas.width = faceSize;
    this.faceCanvas.height = faceSize;
    this.led = new LedFace(this.faceCanvas, { fixedSize: true, background: "#050505" });
    this.led.render({ expression: "neutral", awake: false });
    this.faceTexture = new THREE.CanvasTexture(this.faceCanvas);
    this.faceTexture.colorSpace = THREE.SRGBColorSpace;

    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.355, 0.325),
      new THREE.MeshBasicMaterial({ map: this.faceTexture, toneMapped: false })
    );
    screen.position.set(0, D.headH * 0.53, 0.152);
    this.head.add(screen);
    const bezel = rbox(0.385, 0.355, 0.02, 0.014, M.shellDark);
    bezel.position.set(0, D.headH * 0.53, 0.143);
    this.head.add(bezel);
    this.screenGlow = new THREE.PointLight(0x8f88ff, 0.7, 1.3);
    this.screenGlow.position.set(0, D.headH * 0.53, 0.36);
    this.head.add(this.screenGlow);

    // Ear pods + antenna
    for (const s of [1, -1]) {
      const ear = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.04, 20), M.shellDark);
      ear.rotation.z = Math.PI / 2;
      ear.position.set(s * 0.215, D.headH * 0.52, 0);
      ear.castShadow = true;
      this.head.add(ear);
    }
    const antennaRod = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.11, 8), M.shellDark);
    antennaRod.position.set(0, D.headH + 0.055, -0.03);
    this.head.add(antennaRod);
    this.antennaTip = ball(0.024, M.accent);
    this.antennaTip.position.set(0, D.headH + 0.12, -0.03);
    this.head.add(this.antennaTip);

    // Limbs
    this.armL = buildArm(1, M);
    this.armR = buildArm(-1, M);
    this.chest.add(this.armL.shoulder, this.armR.shoulder);
    this.legL = buildLeg(1, M);
    this.legR = buildLeg(-1, M);
    this.pelvis.add(this.legL.hip, this.legR.hip);

    // ---- animation state ----
    this.pose = restPose();
    this.target = restPose();
    this.motion = null;             // { id, def, start, fn }
    this.queue = [];
    this.world = { x: 0, z: 0, yaw: 0 };
    this.expression = "neutral";
    this.speaking = false;
    this.awake = false;
    this.level = 0;
    this.onMotionEnd = null;
    this._elapsed = 0;
  }

  // ---------------- public API ----------------

  /** Start a motion by catalogue id. Returns false for an unknown id. */
  play(id) {
    const def = MOTION_BY_ID[id];
    const fn = MOTION_FN[id];
    if (!def || !fn) return false;
    this.motion = { id, def, fn, start: this._elapsed, loop: !!def.loop, dur: (def.duration ?? 1500) / 1000 };
    return true;
  }

  /** Abort whatever is running and settle back to the relaxed idle stand. */
  stop() {
    this.motion = null;
  }

  setExpression(e) { this.expression = e; }
  setSpeaking(v, level = 0) { this.speaking = !!v; this.level = level; }
  setAwake(v) { this.awake = !!v; }

  get currentMotion() { return this.motion?.id ?? "stand"; }

  /** Reset the robot to the world origin, facing the camera. */
  resetWorld() {
    this.world.x = 0; this.world.z = 0; this.world.yaw = 0;
  }

  // ---------------- per-frame update ----------------
  update(dt) {
    dt = clamp(dt, 0, 1 / 20);   // a background tab must not teleport the robot
    this._elapsed += dt;

    const p = restPose();
    const ctx = {
      dt,
      t: 0,                 // one-shot progress 0..1
      elapsed: 0,           // seconds since the motion started
      speed: 0,             // forward m/s
      strafe: 0,            // lateral m/s (positive = robot's left)
      yawRate: 0,           // rad/s
      grounded: true,       // let the leg solver plant the feet
      rootYAdd: 0,          // extra vertical offset on top of grounding
      bodyLift: 0,          // raises the whole body off its ground pivot
      blend: 1,             // how strongly this motion overrides idle
    };

    if (this.motion) {
      const m = this.motion;
      ctx.elapsed = this._elapsed - m.start;
      ctx.t = m.loop ? ctx.elapsed : clamp(ctx.elapsed / m.dur, 0, 1);
      m.fn(p, ctx);
      if (!m.loop && ctx.elapsed >= m.dur) {
        if (!m.ended) { m.ended = true; this.onMotionEnd?.(m.id); }
        // A finished one-shot relaxes back to idle — except a pose the robot is
        // meant to HOLD (sitting, lying, T-pose), which keeps driving at t=1
        // so it doesn't stand straight back up the moment it sits down.
        if (!HOLD_POSES.has(m.id)) this.motion = null;
      }
    } else {
      IDLE(p, ctx);
    }

    // Idle life — breathing and micro-sway, damped while a motion is driving.
    const life = 1 - clamp(ctx.blend, 0, 1) * 0.55;
    const T = this._elapsed;
    const breathe = Math.sin(T * 1.35) * 0.012 * life;
    p.chestX += breathe;
    p.spineX += breathe * 0.5;
    p.rootY += Math.sin(T * 1.35) * 0.006 * life;
    p.shoLZ += Math.sin(T * 1.35) * 0.02 * life;
    p.shoRZ += Math.sin(T * 1.35) * 0.02 * life;
    p.headY += Math.sin(T * 0.43) * 0.05 * life;
    p.headZ += Math.sin(T * 0.31) * 0.03 * life;
    // Talking makes the head and hands move — a still robot reads as frozen.
    if (this.speaking) {
      const g = 0.5 + this.level * 2.0;
      p.headX += Math.sin(T * 6.1) * 0.035 * g;
      p.headY += Math.sin(T * 4.3) * 0.05 * g;
      p.chestY += Math.sin(T * 2.7) * 0.02 * g;
    }

    this.target = p;

    // First-order smoothing: gives the mechanism weight without visibly
    // lagging the gait cycles (which run at ~1 Hz).
    const a = 1 - Math.exp(-dt * 22);
    for (const k of POSE_KEYS) {
      this.pose[k] = lerp(this.pose[k], this.target[k], a);
    }

    // World motion. Scaled with the body so stride length still matches ground
    // covered — otherwise a bigger robot appears to skate.
    this.world.yaw += ctx.yawRate * dt;
    const s = Math.sin(this.world.yaw), c = Math.cos(this.world.yaw);
    const k = dt * this.scale;
    this.world.x += (s * ctx.speed + c * ctx.strafe) * k;
    this.world.z += (c * ctx.speed - s * ctx.strafe) * k;
    // Soft room bounds so it can't walk off to infinity while you look away.
    this.world.x = clamp(this.world.x, -5.5, 5.5);
    this.world.z = clamp(this.world.z, -5.5, 5.5);

    this.#apply(ctx);
    this.#renderFace();
  }

  // ---------------- rig application ----------------
  #apply(ctx) {
    const p = this.pose;

    this.root.position.set(this.world.x, 0, this.world.z);
    this.root.rotation.y = this.world.yaw + p.rootYawOff;
    // The body pivots about the ground point under the feet, so a plank or a
    // lie-down rotates the way a real body falls instead of about its navel.
    // Positive rootPitch = tipping forward onto the face.
    this.body.rotation.set(p.rootPitch, 0, p.rootRoll);
    this.body.position.y = 0;

    // The pelvis sits at a FIXED height inside the body. Everything vertical is
    // then done by sliding the body group, which is what makes the grounding
    // pass below work for any pose, including rotated ones.
    this.pelvis.position.y = STAND_HIP_Y + D.hipDrop;

    this.pelvis.rotation.set(-p.pelvisX, p.pelvisY, p.pelvisZ);
    this.spine.rotation.set(-p.spineX, p.spineY, p.spineZ);
    this.chest.rotation.set(-p.chestX, p.chestY, p.chestZ);
    this.neck.rotation.set(-p.neckX, p.neckY, p.neckZ);
    this.head.rotation.set(-p.headX, p.headY, p.headZ);

    this.#applyArm(this.armL, 1, p.shoLX, p.shoLY, p.shoLZ, p.elbL, p.wriLX, p.wriLZ, p.gripL);
    this.#applyArm(this.armR, -1, p.shoRX, p.shoRY, p.shoRZ, p.elbR, p.wriRX, p.wriRZ, p.gripR);
    this.#applyLeg(this.legL, 1, p.hipLX, p.hipLY, p.hipLZ, p.kneL, p.ankLX, p.ankLZ);
    this.#applyLeg(this.legR, -1, p.hipRX, p.hipRY, p.hipRZ, p.kneR, p.ankRX, p.ankRZ);

    // ---- Ground the feet, in world space ----
    // Resolving contact from the transformed sole corners (rather than from the
    // hip/knee angles) is what makes toe-off, tiptoes, kicks, deep squats and
    // the push-up plank all land on the floor from one code path.
    if (ctx.grounded) {
      this.root.updateMatrixWorld(true);
      // matrixWorld includes the root scale; body.position is root-local.
      this.body.position.y = -this.#lowestSoleY() / this.scale;
    }
    // Bob, airtime and lie-down clearance ride on top of the contact solution.
    this.body.position.y += p.rootY + ctx.rootYAdd + ctx.bodyLift;

    // Antenna + core pulse with the voice, so the body reads as "talking" from
    // behind, where the face screen isn't visible.
    const pulse = this.awake ? (this.speaking ? 2.4 + this.level * 3 : 1.2) : 0.25;
    this.materials.accent.emissiveIntensity = lerp(this.materials.accent.emissiveIntensity, pulse, 0.15);
    this.coreLight.intensity = lerp(this.coreLight.intensity, this.awake ? pulse * 0.8 : 0.15, 0.15);
    this.screenGlow.intensity = lerp(this.screenGlow.intensity, this.awake ? 1.0 : 0.15, 0.1);
  }

  #applyArm(arm, side, sx, sy, sz, elb, wx, wz, grip) {
    arm.upper.rotation.set(-sx, side * sy, side * sz);
    arm.elbow.rotation.x = -elb;
    arm.wrist.rotation.set(-wx, 0, side * wz);
    const g = clamp(grip, 0, 1);
    for (const f of arm.fingers) {
      f.knuckle.rotation.x = -g * 1.35;
      f.mid.rotation.x = -g * 1.15;
    }
    arm.thumb.rotation.x = -g * 0.9;
  }

  #applyLeg(leg, side, hx, hy, hz, kne, ax, az) {
    leg.thigh.rotation.set(-hx, side * hy, side * hz);
    leg.knee.rotation.x = kne;
    leg.ankle.rotation.set(-ax, 0, side * az);
  }

  /** World Y of the lowest sole corner across both feet. */
  #lowestSoleY() {
    let lowest = Infinity;
    for (const leg of [this.legL, this.legR]) {
      const mesh = leg.foot.children[0];
      for (const c of mesh.userData.corners) {
        _scratch.copy(c).applyMatrix4(mesh.matrixWorld);
        if (_scratch.y < lowest) lowest = _scratch.y;
      }
    }
    return Number.isFinite(lowest) ? lowest : 0;
  }

  #renderFace() {
    this.led.render({
      expression: this.expression,
      speaking: this.speaking,
      awake: this.awake,
      listening: this.awake && !this.speaking,
      level: this.level,
    });
    this.faceTexture.needsUpdate = true;
  }
}

// Poses the robot stays in after the motion "finishes", instead of springing
// back to a stand. Without this, sitting down would immediately stand back up.
const HOLD_POSES = new Set(["sit_down", "lie_down", "t_pose", "cross_arms", "hands_on_hips"]);

// ============================================================
// Motion library
// ============================================================

/** Relaxed idle: weight shifting, slow breathing, an occasional glance. */
function IDLE(p, ctx) {
  ctx.blend = 0;
  const t = performance.now() / 1000;
  const sway = Math.sin(t * 0.6);
  p.pelvisZ = sway * 0.02;
  p.spineZ = -sway * 0.015;
  p.hipLZ = sway * 0.012;
  p.hipRZ = -sway * 0.012;
  p.shoLX = Math.sin(t * 0.5) * 0.03;
  p.shoRX = Math.sin(t * 0.5 + 1.1) * 0.03;
  p.kneL = 0.06 + Math.max(0, sway) * 0.05;
  p.kneR = 0.06 + Math.max(0, -sway) * 0.05;
}

/**
 * Shared biped gait. `cfg` scales it from a careful backward shuffle all the
 * way up to a run with a flight phase.
 */
function gait(p, ctx, cfg) {
  const {
    period = 1.05, hipAmp = 0.44, kneeSwing = 1.15, armAmp = 0.55,
    speed = 0.85, bob = 0.035, lean = 0.05, dir = 1, footClear = 0.30,
  } = cfg;

  const theta = ((ctx.elapsed / period) % 1) * TAU;

  // Per-leg curves. phi = 0 is heel strike for that leg.
  const leg = (phi) => {
    const hip = hipAmp * Math.cos(phi) * dir;
    // Two knee bumps: loading response just after contact, then the big swing.
    const knee = 0.10
      + 0.28 * bump(phi, 0.85, 0.9)
      + kneeSwing * bump(phi, 4.15, 1.15);
    // Dorsiflex through stance, snap into plantarflexion at toe-off.
    const ankle = 0.08 * Math.cos(phi) - footClear * bump(phi, 3.55, 0.75)
      + 0.18 * bump(phi, 5.4, 0.9);
    return { hip, knee, ankle };
  };

  const R = leg(theta);
  const L = leg(theta + Math.PI);

  p.hipRX = R.hip; p.kneR = R.knee; p.ankRX = R.ankle;
  p.hipLX = L.hip; p.kneL = L.knee; p.ankLX = L.ankle;

  // Pelvis: vertical bob at 2x step rate, lateral roll at 1x (Trendelenburg).
  p.rootY = -bob * 0.5 + bob * 0.5 * Math.cos(2 * theta);
  p.pelvisZ = 0.055 * Math.sin(theta);
  p.pelvisY = 0.10 * Math.sin(theta) * dir;

  // Counter-rotating torso, forward lean proportional to speed.
  p.chestY = -0.16 * Math.sin(theta) * dir;
  p.chestX = lean;
  p.spineX = lean * 0.5;
  p.spineZ = -0.03 * Math.sin(theta);
  // Head stays level and forward-facing — that's what sells a real gait.
  p.headY = 0.06 * Math.sin(theta) * dir;
  p.headX = -lean * 0.7;

  // Contralateral arm swing.
  p.shoRX = -armAmp * Math.cos(theta) * dir;
  p.shoLX = armAmp * Math.cos(theta) * dir;
  p.shoLZ = 0.10; p.shoRZ = 0.10;
  p.elbL = 0.34 + 0.30 * Math.max(0, p.shoLX);
  p.elbR = 0.34 + 0.30 * Math.max(0, p.shoRX);
  p.gripL = 0.35; p.gripR = 0.35;

  ctx.speed = speed;
}

const MOTION_FN = {
  // ---------------- Locomotion ----------------
  walk_forward: (p, ctx) => gait(p, ctx, {}),

  walk_backward: (p, ctx) => gait(p, ctx, {
    period: 1.25, hipAmp: 0.30, kneeSwing: 0.85, armAmp: 0.32,
    speed: -0.45, bob: 0.025, lean: -0.04, dir: -1, footClear: 0.18,
  }),

  run: (p, ctx) => {
    gait(p, ctx, {
      period: 0.68, hipAmp: 0.70, kneeSwing: 1.75, armAmp: 0.95,
      speed: 2.1, bob: 0.05, lean: 0.20, footClear: 0.45,
    });
    // Flight phase: both feet leave the ground twice per cycle.
    const theta = ((ctx.elapsed / 0.68) % 1) * TAU;
    ctx.rootYAdd = 0.055 * Math.max(0, Math.sin(2 * theta));
    p.elbL = 1.35; p.elbR = 1.35;
    p.gripL = 0.8; p.gripR = 0.8;
  },

  march_in_place: (p, ctx) => {
    const theta = ((ctx.elapsed / 1.1) % 1) * TAU;
    const leg = (phi) => ({
      hip: 0.70 * Math.max(0, Math.sin(phi)) ** 0.8,
      knee: 1.45 * Math.max(0, Math.sin(phi)) ** 0.8 + 0.08,
      ankle: -0.25 * Math.max(0, Math.sin(phi)),
    });
    const R = leg(theta), L = leg(theta + Math.PI);
    p.hipRX = R.hip; p.kneR = R.knee; p.ankRX = R.ankle;
    p.hipLX = L.hip; p.kneL = L.knee; p.ankLX = L.ankle;
    p.pelvisZ = 0.05 * Math.sin(theta);
    p.shoRX = -0.75 * Math.sin(theta); p.shoLX = 0.75 * Math.sin(theta);
    p.elbL = 0.9; p.elbR = 0.9;
    p.chestY = -0.10 * Math.sin(theta);
    p.gripL = 0.6; p.gripR = 0.6;
  },

  turn_left:  (p, ctx) => turnStep(p, ctx, +1),
  turn_right: (p, ctx) => turnStep(p, ctx, -1),

  side_step_left:  (p, ctx) => sideStep(p, ctx, +1),
  side_step_right: (p, ctx) => sideStep(p, ctx, -1),

  spin: (p, ctx) => {
    const t = ctx.t;
    // Little shuffle steps while the whole body rotates a full turn.
    const theta = ((ctx.elapsed / 0.5) % 1) * TAU;
    p.hipRX = 0.22 * Math.cos(theta); p.hipLX = -0.22 * Math.cos(theta);
    p.kneR = 0.12 + 0.55 * bump(theta, 4.2, 1.2);
    p.kneL = 0.12 + 0.55 * bump(theta + Math.PI, 4.2, 1.2);
    p.shoLZ = 0.35 + 0.5 * beat(t, 0, 1);
    p.shoRZ = 0.35 + 0.5 * beat(t, 0, 1);
    p.shoLX = 0.25; p.shoRX = 0.25;
    p.elbL = 0.5; p.elbR = 0.5;
    p.headY = 0.3 * Math.sin(ctx.elapsed * 6);
    // Bell-shaped rate: ∫(π/2)·sin(πt)dt over [0,1] is exactly 1, so this
    // integrates to precisely one full turn, eased in and out.
    ctx.yawRate = (TAU / 3.0) * (Math.PI / 2) * Math.sin(Math.PI * t);
  },

  // ---------------- Posture ----------------
  stand: (p, ctx) => IDLE(p, ctx),

  squat: (p, ctx) => {
    const d = beat(ctx.t, 0.05, 0.95);   // down, hold, up
    squatPose(p, d);
  },

  squat_reps: (p, ctx) => {
    const d = (1 - Math.cos((ctx.elapsed / 1.4) * TAU)) / 2;
    squatPose(p, d);
    p.headX = -0.05 - d * 0.1;
  },

  crouch: (p, ctx) => {
    const d = beat(ctx.t, 0.05, 0.95);
    squatPose(p, d * 0.9);
    p.chestX = 0.30 * d;      // lean in to inspect the floor
    p.headX = -0.35 * d;
    p.shoLX = 0.35 * d; p.shoRX = 0.35 * d;
    p.elbL = 0.5 + 0.4 * d; p.elbR = 0.5 + 0.4 * d;
  },

  sit_down: (p, ctx) => {
    const d = smooth(seg(ctx.t, 0.05, 0.85));
    p.hipLX = 1.52 * d; p.hipRX = 1.52 * d;
    p.kneL = 1.55 * d; p.kneR = 1.55 * d;
    p.ankLX = 0.10 * d; p.ankRX = 0.10 * d;
    p.hipLZ = 0.10 * d; p.hipRZ = 0.10 * d;
    p.chestX = 0.10 * d;
    // Hands come to rest on the thighs.
    p.shoLX = 0.45 * d; p.shoRX = 0.45 * d;
    p.elbL = 0.20 + 0.75 * d; p.elbR = 0.20 + 0.75 * d;
    // No manual height: thigh horizontal + shin vertical is exactly a chair,
    // and the leg solver drops the hips to seat height on its own.
  },

  stand_up: (p, ctx) => {
    const d = 1 - smooth(seg(ctx.t, 0.1, 0.9));
    p.hipLX = 1.52 * d; p.hipRX = 1.52 * d;
    p.kneL = 1.55 * d; p.kneR = 1.55 * d;
    p.chestX = 0.35 * beat(ctx.t, 0.1, 0.6);   // lean forward to get up
    p.shoLX = 0.6 * d; p.shoRX = 0.6 * d;
    p.elbL = 0.2 + 0.6 * d; p.elbR = 0.2 + 0.6 * d;
  },

  lie_down: (p, ctx) => {
    // Sit first, then roll back until flat — nobody lies down from standing.
    const sit = smooth(seg(ctx.t, 0.0, 0.4));
    const down = smooth(seg(ctx.t, 0.35, 0.9));
    p.hipLX = lerp(0, 1.55, sit) * (1 - down) + 0.12 * down;
    p.hipRX = p.hipLX;
    p.kneL = lerp(0.05, 1.5, sit) * (1 - down) + 0.10 * down;
    p.kneR = p.kneL;
    // Negative pitch tips backwards, so it lands on its back, face up.
    p.rootPitch = -down * (Math.PI / 2);
    p.shoLZ = 0.12 + 0.55 * down; p.shoRZ = 0.12 + 0.55 * down;
    p.shoLX = 0.2 * (1 - down); p.shoRX = 0.2 * (1 - down);
    p.elbL = 0.25; p.elbR = 0.25;
    p.headX = 0.25 * down;                   // chin tucked, looking up the body
    // Foot contact is meaningless once horizontal — the whole BACK is the
    // contact surface — so grounding is handed over to an explicit lift of the
    // torso's half-thickness, blended in as it goes down.
    ctx.grounded = down < 0.02;
    ctx.bodyLift = down * 0.17;
  },

  balance_one_leg: (p, ctx) => {
    const d = smooth(seg(ctx.t, 0.05, 0.3)) * (1 - smooth(seg(ctx.t, 0.8, 1.0)));
    const wob = Math.sin(ctx.elapsed * 4.7) * 0.05 + Math.sin(ctx.elapsed * 7.3) * 0.025;
    p.hipRX = 0.75 * d;
    p.kneR = 1.25 * d;
    p.ankRX = -0.25 * d;
    p.hipRZ = 0.18 * d;
    p.shoLZ = 0.12 + 1.30 * d; p.shoRZ = 0.12 + 1.30 * d;   // arms out for balance
    p.elbL = 0.18; p.elbR = 0.18;
    p.pelvisZ = (-0.06 + wob) * d;
    p.spineZ = (0.04 - wob * 0.6) * d;
    p.hipLZ = wob * 0.4 * d;
    p.ankLZ = -wob * 0.5 * d;
    p.headZ = wob * 0.5 * d;
  },

  lean_forward: (p, ctx) => {
    const d = beat(ctx.t, 0.05, 0.95);
    p.hipLX = 0.30 * d; p.hipRX = 0.30 * d;
    p.chestX = 0.45 * d;
    p.spineX = 0.20 * d;
    p.headX = -0.30 * d;
    p.kneL = 0.05 + 0.20 * d; p.kneR = 0.05 + 0.20 * d;
    p.shoLX = -0.25 * d; p.shoRX = -0.25 * d;
    p.ankLX = 0.16 * d; p.ankRX = 0.16 * d;
  },

  t_pose: (p, ctx) => {
    const d = smooth(seg(ctx.t, 0.05, 0.45));
    p.shoLZ = lerp(0.12, Math.PI / 2, d);
    p.shoRZ = lerp(0.12, Math.PI / 2, d);
    p.elbL = 0.20 * (1 - d); p.elbR = 0.20 * (1 - d);
    p.kneL = 0.03; p.kneR = 0.03;
  },

  // ---------------- Social ----------------
  wave_hi: (p, ctx) => {
    const t = ctx.elapsed;
    // Exactly matches the Python script logic
    const raise_progress = Math.min(t, 1.0);
    p.shoRX = 0.0;
    p.shoRZ = 1.57 * raise_progress;
    
    if (t > 0.5) {
      p.elbR = 1.5 + Math.sin(t * 5.0) * 1.0;
    } else {
      p.elbR = 0.0;
    }
  },

  wave_hello: (p, ctx) => {
    const up = smooth(seg(ctx.t, 0.0, 0.3)) * (1 - smooth(seg(ctx.t, 0.82, 1.0)));
    p.shoRX = 0.35 * up;
    p.shoRZ = 0.12 + 1.42 * up;
    p.elbR = 0.2 + 1.05 * up;
    p.wriRZ = Math.sin(ctx.t * TAU * 3.4) * 0.75 * up;
    p.wriRX = 0.2 * up;
    p.headZ = -0.07 * up;
    p.chestY = -0.10 * up;
    p.shoLX = -0.06 * up;
  },

  wave_goodbye: (p, ctx) => {
    const up = smooth(seg(ctx.t, 0.0, 0.32)) * (1 - smooth(seg(ctx.t, 0.85, 1.0)));
    p.shoRX = 0.25 * up;
    p.shoRZ = 0.12 + 1.72 * up;          // higher than hello
    p.elbR = 0.2 + 0.65 * up;
    p.wriRZ = Math.sin(ctx.t * TAU * 2.1) * 0.6 * up;
    p.headX = 0.06 * up;
    p.headZ = 0.05 * up;
  },

  handshake: (p, ctx) => {
    const reach = smooth(seg(ctx.t, 0.0, 0.28));
    const release = 1 - smooth(seg(ctx.t, 0.82, 1.0));
    const shakeWin = seg(ctx.t, 0.32, 0.78);
    const shake = shakeWin > 0 && shakeWin < 1 ? Math.sin(shakeWin * TAU * 3) : 0;
    const a = reach * release;
    p.shoRX = 1.02 * a + shake * 0.16 * a;
    p.shoRZ = 0.12 + 0.22 * a;
    p.shoRY = -0.24 * a;                 // bring the hand to the midline
    p.elbR = 0.85 * a - shake * 0.30 * a;
    p.wriRX = 0.25 * a;
    p.gripR = smooth(seg(ctx.t, 0.28, 0.4)) * release * 0.75;
    p.chestX = 0.12 * a;
    p.chestY = -0.16 * a;
    p.headX = -0.10 * a;
    p.hipLX = 0.08 * a; p.hipRX = 0.08 * a;
  },

  high_five: (p, ctx) => {
    const a = smooth(seg(ctx.t, 0.0, 0.25)) * (1 - smooth(seg(ctx.t, 0.75, 1.0)));
    const slap = beat(ctx.t, 0.3, 0.45);
    p.shoRX = 0.55 * a + slap * 0.35;
    p.shoRZ = 0.12 + 1.15 * a;
    p.elbR = 0.35 + 0.55 * a - slap * 0.3;
    p.wriRX = -0.3 * a;
    p.gripR = 0;
    p.chestX = slap * 0.12;
    p.hipLX = 0.06 * a; p.hipRX = 0.06 * a;
  },

  bow: (p, ctx) => {
    const d = beat(ctx.t, 0.08, 0.92);
    p.hipLX = 0.62 * d; p.hipRX = 0.62 * d;
    p.spineX = 0.28 * d;
    p.chestX = 0.20 * d;
    p.headX = 0.18 * d;                 // chin tucks in
    p.shoLX = -0.30 * d; p.shoRX = -0.30 * d;
    p.shoLZ = 0.12 - 0.06 * d; p.shoRZ = 0.12 - 0.06 * d;
    p.elbL = 0.2 + 0.1 * d; p.elbR = 0.2 + 0.1 * d;
    p.kneL = 0.05 + 0.10 * d; p.kneR = 0.05 + 0.10 * d;
    p.ankLX = 0.18 * d; p.ankRX = 0.18 * d;
  },

  salute: (p, ctx) => {
    const a = smooth(seg(ctx.t, 0.0, 0.18)) * (1 - smooth(seg(ctx.t, 0.8, 1.0)));
    p.shoRX = 0.30 * a;
    p.shoRZ = 0.12 + 1.05 * a;
    p.shoRY = -0.45 * a;
    p.elbR = 0.2 + 2.15 * a;             // hand snaps to the brow
    p.wriRZ = -0.35 * a;
    p.gripR = 0;
    p.chestX = -0.05 * a;                // chest out, at attention
    p.hipLZ = -0.03 * a; p.hipRZ = -0.03 * a;
    p.kneL = 0.02; p.kneR = 0.02;
  },

  clap: (p, ctx) => {
    const a = smooth(seg(ctx.t, 0.0, 0.2)) * (1 - smooth(seg(ctx.t, 0.85, 1.0)));
    const c = (Math.sin(ctx.t * TAU * 4.5) + 1) / 2;   // hands together / apart
    p.shoLX = 0.85 * a; p.shoRX = 0.85 * a;
    p.shoLZ = 0.12 + (0.10 + 0.30 * c) * a;
    p.shoRZ = 0.12 + (0.10 + 0.30 * c) * a;
    p.shoLY = -0.55 * a; p.shoRY = -0.55 * a;
    p.elbL = 1.35 * a + 0.2; p.elbR = 1.35 * a + 0.2;
    p.chestX = 0.06 * a - c * 0.04;
    p.headX = -0.05 * a;
  },

  thumbs_up: (p, ctx) => {
    const a = smooth(seg(ctx.t, 0.0, 0.25)) * (1 - smooth(seg(ctx.t, 0.78, 1.0)));
    p.shoRX = 0.55 * a;
    p.shoRZ = 0.12 + 0.35 * a;
    p.shoRY = -0.35 * a;
    p.elbR = 0.2 + 1.55 * a;
    p.wriRZ = -0.55 * a;
    p.gripR = a;                          // fist, thumb reads as extended
    p.chestY = -0.12 * a;
    p.headZ = -0.06 * a;
  },

  celebrate: (p, ctx) => {
    const a = smooth(seg(ctx.t, 0.0, 0.2)) * (1 - smooth(seg(ctx.t, 0.85, 1.0)));
    const b = Math.sin(ctx.elapsed * 8);
    p.shoLX = 0.15 * a; p.shoRX = 0.15 * a;
    p.shoLZ = 0.12 + (2.45 + b * 0.12) * a;
    p.shoRZ = 0.12 + (2.45 - b * 0.12) * a;
    p.elbL = 0.35 * a; p.elbR = 0.35 * a;
    p.gripL = a; p.gripR = a;
    p.chestX = -0.12 * a;
    p.headX = -0.20 * a;                  // looking up
    const hop = Math.max(0, Math.sin(ctx.elapsed * 8)) * 0.05 * a;
    ctx.rootYAdd = hop;
    p.kneL = 0.05 + 0.25 * a * (1 - Math.max(0, b)); p.kneR = p.kneL;
  },

  shrug: (p, ctx) => {
    const a = beat(ctx.t, 0.08, 0.92);
    p.shoLZ = 0.12 + 0.62 * a; p.shoRZ = 0.12 + 0.62 * a;
    p.shoLX = -0.18 * a; p.shoRX = -0.18 * a;
    p.elbL = 0.2 + 1.25 * a; p.elbR = 0.2 + 1.25 * a;
    p.wriLZ = 0.5 * a; p.wriRZ = 0.5 * a;   // palms turn up
    p.neckX = 0.10 * a;                     // head sinks between the shoulders
    p.headZ = 0.10 * a;
    p.chestX = 0.05 * a;
  },

  cross_arms: (p, ctx) => {
    const a = smooth(seg(ctx.t, 0.05, 0.5));
    p.shoLX = 0.62 * a; p.shoRX = 0.62 * a;
    p.shoLY = -0.85 * a; p.shoRY = -0.85 * a;
    p.shoLZ = 0.12 + 0.18 * a; p.shoRZ = 0.12 + 0.30 * a;
    p.elbL = 0.2 + 1.95 * a; p.elbR = 0.2 + 2.05 * a;
    p.gripL = 0.3 * a; p.gripR = 0.3 * a;
    p.chestX = -0.05 * a;
  },

  hands_on_hips: (p, ctx) => {
    const a = smooth(seg(ctx.t, 0.05, 0.45));
    p.shoLX = -0.15 * a; p.shoRX = -0.15 * a;
    p.shoLZ = 0.12 + 0.60 * a; p.shoRZ = 0.12 + 0.60 * a;
    p.shoLY = 0.55 * a; p.shoRY = 0.55 * a;
    p.elbL = 0.2 + 1.85 * a; p.elbR = 0.2 + 1.85 * a;
    p.chestX = -0.10 * a;
    p.hipLZ = 0.06 * a; p.hipRZ = 0.06 * a;
  },

  thinking_pose: (p, ctx) => {
    const a = smooth(seg(ctx.t, 0.05, 0.35)) * (1 - smooth(seg(ctx.t, 0.88, 1.0)));
    p.shoRX = 0.62 * a;
    p.shoRY = -0.55 * a;
    p.shoRZ = 0.12 + 0.28 * a;
    p.elbR = 0.2 + 2.25 * a;              // hand up to the chin
    p.wriRX = 0.35 * a;
    p.gripR = 0.55 * a;
    p.shoLX = 0.30 * a; p.shoLY = -0.55 * a; p.elbL = 0.2 + 1.45 * a;  // supporting elbow
    p.headZ = 0.16 * a;
    p.headX = 0.10 * a;
    p.headY = -0.14 * a + Math.sin(ctx.elapsed * 1.6) * 0.05 * a;
    p.chestX = 0.06 * a;
  },

  hug: (p, ctx) => {
    const open = smooth(seg(ctx.t, 0.0, 0.3));
    const close = smooth(seg(ctx.t, 0.4, 0.7));
    const release = 1 - smooth(seg(ctx.t, 0.88, 1.0));
    const a = release;
    p.shoLX = lerp(0.55, 0.95, close) * open * a;
    p.shoRX = p.shoLX;
    p.shoLZ = 0.12 + lerp(0.95, 0.15, close) * open * a;
    p.shoRZ = p.shoLZ;
    p.shoLY = lerp(0.15, -0.75, close) * open * a;
    p.shoRY = p.shoLY;
    p.elbL = 0.2 + lerp(0.35, 1.55, close) * open * a;
    p.elbR = p.elbL;
    p.chestX = 0.14 * close * a;
    p.headX = 0.08 * close * a;
    p.headZ = 0.12 * close * a;
  },

  dance: (p, ctx) => {
    const t = ctx.elapsed;
    const b = t * 3.0;                    // ~115 bpm groove
    const s = Math.sin(b * TAU / 2);
    const s2 = Math.sin(b * TAU / 4);
    p.pelvisZ = s * 0.13;
    p.pelvisY = s2 * 0.22;
    p.spineZ = -s * 0.10;
    p.chestY = -s2 * 0.28;
    p.chestX = Math.sin(b * TAU) * 0.06;
    p.headY = s2 * 0.30;
    p.headZ = -s * 0.16;
    p.headX = Math.sin(b * TAU) * 0.10;
    p.shoLZ = 0.35 + 0.75 * (0.5 + 0.5 * Math.sin(b * TAU / 2));
    p.shoRZ = 0.35 + 0.75 * (0.5 + 0.5 * Math.sin(b * TAU / 2 + Math.PI));
    p.shoLX = 0.35 * Math.sin(b * TAU / 2 + 0.6);
    p.shoRX = 0.35 * Math.sin(b * TAU / 2 + Math.PI + 0.6);
    p.elbL = 0.9 + 0.5 * Math.sin(b * TAU / 2);
    p.elbR = 0.9 + 0.5 * Math.sin(b * TAU / 2 + Math.PI);
    p.gripL = 0.5; p.gripR = 0.5;
    const bounce = Math.abs(Math.sin(b * TAU / 2));
    p.kneL = 0.12 + 0.42 * bounce;
    p.kneR = 0.12 + 0.42 * (1 - bounce);
    p.hipLX = 0.10 * s; p.hipRX = -0.10 * s;
    p.hipLZ = 0.05 + 0.05 * s; p.hipRZ = 0.05 - 0.05 * s;
  },

  // ---------------- Manipulation ----------------
  point_forward: (p, ctx) => pointPose(p, ctx, 0),
  point_left:    (p, ctx) => pointPose(p, ctx, +1),
  point_right:   (p, ctx) => pointPose(p, ctx, -1),

  reach_forward: (p, ctx) => {
    const a = beat(ctx.t, 0.05, 0.95);
    p.shoLX = 1.45 * a; p.shoRX = 1.45 * a;
    p.shoLZ = 0.12 + 0.10 * a; p.shoRZ = 0.12 + 0.10 * a;
    p.elbL = 0.2 * (1 - a) + 0.15 * a; p.elbR = p.elbL;
    p.wriLX = -0.25 * a; p.wriRX = -0.25 * a;
    p.gripL = 0; p.gripR = 0;
    p.chestX = 0.14 * a;
    p.hipLX = 0.12 * a; p.hipRX = 0.12 * a;
    p.kneL = 0.05 + 0.12 * a; p.kneR = 0.05 + 0.12 * a;
  },

  pick_up: (p, ctx) => {
    const down = smooth(seg(ctx.t, 0.0, 0.35));
    const grab = smooth(seg(ctx.t, 0.38, 0.5));
    const up = smooth(seg(ctx.t, 0.55, 0.9));
    const crouch = down * (1 - up);
    squatPose(p, crouch * 0.85);
    p.chestX = 0.30 * crouch;
    p.headX = -0.30 * crouch + 0.1 * up;
    // Reach down, close the hand, lift it back to chest height.
    p.shoRX = lerp(0.55, 1.15, down) * down * (1 - up) + 0.95 * up;
    p.shoLX = p.shoRX * 0.85;
    p.elbR = 0.2 + 0.25 * down + 1.35 * up;
    p.elbL = p.elbR * 0.9;
    p.shoRY = -0.20 * up; p.shoLY = -0.20 * up;
    p.gripR = grab; p.gripL = grab;
    p.wriRX = 0.3 * up; p.wriLX = 0.3 * up;
  },

  place_down: (p, ctx) => {
    const down = smooth(seg(ctx.t, 0.05, 0.5));
    const open = smooth(seg(ctx.t, 0.55, 0.68));
    const up = smooth(seg(ctx.t, 0.72, 1.0));
    const crouch = down * (1 - up);
    squatPose(p, crouch * 0.8);
    p.chestX = 0.26 * crouch;
    p.headX = -0.28 * crouch;
    p.shoRX = lerp(0.95, 1.10, down) * (1 - up * 0.9);
    p.shoLX = p.shoRX * 0.85;
    p.elbR = 0.2 + 1.35 * (1 - down) + 0.25 * down;
    p.elbL = p.elbR * 0.9;
    p.gripR = 1 - open; p.gripL = 1 - open;
  },

  offer_hand: (p, ctx) => {
    const a = beat(ctx.t, 0.05, 0.95);
    p.shoRX = 0.95 * a;
    p.shoRY = -0.22 * a;
    p.shoRZ = 0.12 + 0.25 * a;
    p.elbR = 0.2 + 1.05 * a;
    p.wriRX = -0.55 * a;                   // palm rolls face-up
    p.wriRZ = -0.45 * a;
    p.gripR = 0;
    p.chestY = -0.12 * a;
    p.headX = 0.06 * a;
  },

  // ---------------- Head ----------------
  nod_yes: (p, ctx) => {
    const a = smooth(seg(ctx.t, 0, 0.15)) * (1 - smooth(seg(ctx.t, 0.85, 1)));
    p.headX = Math.sin(ctx.t * TAU * 2.5) * 0.32 * a;
    p.neckX = Math.sin(ctx.t * TAU * 2.5) * 0.10 * a;
    p.chestX = Math.sin(ctx.t * TAU * 2.5) * 0.03 * a;
  },

  shake_no: (p, ctx) => {
    const a = smooth(seg(ctx.t, 0, 0.15)) * (1 - smooth(seg(ctx.t, 0.85, 1)));
    p.headY = Math.sin(ctx.t * TAU * 2.5) * 0.46 * a;
    p.neckY = Math.sin(ctx.t * TAU * 2.5) * 0.12 * a;
    p.chestY = Math.sin(ctx.t * TAU * 2.5) * 0.05 * a;
    p.shoLZ = 0.12 + 0.18 * a; p.shoRZ = 0.12 + 0.18 * a;
    p.wriLZ = 0.4 * a; p.wriRZ = 0.4 * a;
  },

  tilt_head: (p, ctx) => {
    const a = beat(ctx.t, 0.05, 0.95);
    p.headZ = 0.42 * a;
    p.neckZ = 0.12 * a;
    p.headY = -0.12 * a;
    p.chestZ = -0.05 * a;
  },

  look_around: (p, ctx) => {
    const a = smooth(seg(ctx.t, 0, 0.12)) * (1 - smooth(seg(ctx.t, 0.88, 1)));
    const s = Math.sin(ctx.t * TAU * 1.25);
    p.headY = s * 0.72 * a;
    p.neckY = s * 0.20 * a;
    p.chestY = s * 0.18 * a;
    p.headX = -0.06 * a + Math.sin(ctx.t * TAU * 2.5) * 0.05 * a;
    p.pelvisY = s * 0.06 * a;
  },

  // ---------------- Exercise & fun ----------------
  push_up: (p, ctx) => {
    // Plank, pivoted about the toes. The rep is literally the body angle
    // changing as the elbows bend — no separate height fudge needed, because
    // the body rotates about the ground point the feet are already on.
    const enter = smooth(clamp(ctx.elapsed / 1.0, 0, 1));
    const rep = (1 - Math.cos((Math.max(0, ctx.elapsed - 1.0) / 1.3) * TAU)) / 2;
    const tilt = lerp(0.37, 0.14, rep);      // shoulder height above the toes
    p.rootPitch = enter * (Math.PI / 2 - tilt);
    p.hipLX = 0.05; p.hipRX = 0.05;
    p.kneL = 0.04; p.kneR = 0.04;
    p.ankLX = -0.60 * enter; p.ankRX = -0.60 * enter;   // up on the toes
    p.shoLZ = 0.12 + 0.50 * enter; p.shoRZ = 0.12 + 0.50 * enter;
    p.shoLX = 1.55 * enter; p.shoRX = 1.55 * enter;     // arms perpendicular, to the floor
    p.elbL = 0.10 + 1.30 * rep * enter; p.elbR = p.elbL;
    p.wriLX = -0.35 * enter; p.wriRX = -0.35 * enter;
    p.headX = -0.30 * enter;                            // head up, eyes forward
    p.gripL = 0; p.gripR = 0;
  },

  jumping_jack: (p, ctx) => {
    const j = (1 - Math.cos((ctx.elapsed / 0.62) * TAU)) / 2;   // 0 = closed, 1 = open
    p.shoLZ = 0.12 + 2.75 * j;
    p.shoRZ = 0.12 + 2.75 * j;
    p.elbL = 0.16; p.elbR = 0.16;
    p.hipLZ = 0.30 * j; p.hipRZ = 0.30 * j;
    p.kneL = 0.05 + 0.30 * (1 - j); p.kneR = p.kneL;
    p.ankLZ = -0.18 * j; p.ankRZ = -0.18 * j;
    p.headX = -0.08 * j;
    ctx.rootYAdd = Math.max(0, Math.sin((ctx.elapsed / 0.62) * TAU)) * 0.09;
  },

  jump: (p, ctx) => {
    const crouch = beat(ctx.t, 0.0, 0.32);
    const air = beat(ctx.t, 0.30, 0.82);
    const land = beat(ctx.t, 0.80, 1.0);
    const c = Math.max(crouch, land * 0.7);
    p.hipLX = 0.85 * c; p.hipRX = 0.85 * c;
    p.kneL = 1.25 * c; p.kneR = 1.25 * c;
    p.ankLX = 0.42 * c; p.ankRX = 0.42 * c;
    p.chestX = 0.28 * c;
    p.shoLX = -0.85 * c + 1.6 * air; p.shoRX = p.shoLX;
    p.shoLZ = 0.12 + 0.9 * air; p.shoRZ = p.shoLZ;
    p.elbL = 0.25; p.elbR = 0.25;
    // Tuck the legs at the top of the arc. Grounding stays on, so the crouch
    // and the landing plant themselves; the airtime is layered on top.
    p.kneL += 0.75 * air; p.kneR += 0.75 * air;
    p.hipLX += 0.30 * air; p.hipRX += 0.30 * air;
    p.ankLX -= 0.45 * air; p.ankRX -= 0.45 * air;
    ctx.rootYAdd = 0.55 * air;
  },

  kick_right: (p, ctx) => kickPose(p, ctx, -1),
  kick_left:  (p, ctx) => kickPose(p, ctx, +1),

  stretch: (p, ctx) => {
    const a = beat(ctx.t, 0.05, 0.95);
    const twist = Math.sin(ctx.t * TAU) * 0.12;
    p.shoLZ = 0.12 + 2.65 * a; p.shoRZ = 0.12 + 2.65 * a;
    p.shoLX = -0.25 * a; p.shoRX = -0.25 * a;
    p.elbL = 0.30 * a; p.elbR = 0.30 * a;
    p.gripL = 0.25 * a; p.gripR = 0.25 * a;
    p.chestX = -0.28 * a;                 // arch backwards
    p.spineX = -0.14 * a;
    p.headX = -0.34 * a;
    p.chestY = twist * a;
    p.kneL = 0.02; p.kneR = 0.02;
    p.ankLX = -0.16 * a; p.ankRX = -0.16 * a;   // rise onto the toes
    ctx.rootYAdd = 0.035 * a;
  },

  warmup: (p, ctx) => {
    const s = Math.sin(ctx.elapsed * 2.2);
    p.chestY = s * 0.55;
    p.spineY = s * 0.22;
    p.pelvisY = s * 0.12;
    p.headY = s * 0.25;
    p.shoLZ = 0.12 + 0.55;
    p.shoRZ = 0.12 + 0.55;
    p.shoLX = s * 0.85;
    p.shoRX = -s * 0.85;
    p.elbL = 0.55; p.elbR = 0.55;
    p.kneL = 0.14; p.kneR = 0.14;
    p.hipLZ = 0.10; p.hipRZ = 0.10;
  },
};

// ---------------- shared sub-poses ----------------

/** `d` 0 → standing, 1 → deep squat. Grounding keeps the feet planted. */
function squatPose(p, d) {
  p.hipLX = 1.35 * d; p.hipRX = 1.35 * d;
  p.kneL = 0.05 + 1.75 * d; p.kneR = 0.05 + 1.75 * d;
  p.ankLX = 0.62 * d; p.ankRX = 0.62 * d;
  p.hipLZ = 0.14 * d; p.hipRZ = 0.14 * d;
  p.chestX = 0.32 * d;                   // torso leans to keep the COM over the feet
  p.spineX = 0.10 * d;
  p.headX = -0.26 * d;
  p.shoLX = 0.95 * d; p.shoRX = 0.95 * d;   // arms counterbalance forward
  p.elbL = 0.2 + 0.35 * d; p.elbR = 0.2 + 0.35 * d;
  p.shoLZ = 0.12 + 0.10 * d; p.shoRZ = 0.12 + 0.10 * d;
}

/** `dir` +1 points to the robot's left, -1 to its right, 0 straight ahead. */
function pointPose(p, ctx, dir) {
  const a = beat(ctx.t, 0.05, 0.95);
  // Pointing left is done with the left arm — pointing across the body reads badly.
  const useLeft = dir > 0;
  const S = useLeft ? "L" : "R";
  const O = useLeft ? "R" : "L";
  const side = useLeft ? 1 : -1;
  p[`sho${S}X`] = (dir === 0 ? 1.42 : 0.95) * a;
  p[`sho${S}Z`] = 0.12 + (dir === 0 ? 0.05 : 1.05) * a;
  p[`sho${S}Y`] = (dir === 0 ? -0.12 : 0.35) * a;
  p[`elb${S}`] = 0.2 * (1 - a) + 0.12 * a;
  p[`grip${S}`] = 0.85 * a;                // fist with the index finger out
  p[`sho${O}X`] = -0.12 * a;
  p.chestY = -side * 0.22 * a * (dir === 0 ? 0.4 : 1);
  p.headY = side * 0.30 * a * (dir === 0 ? 0.2 : 1);
  p.headX = dir === 0 ? -0.05 * a : 0;
}

/** `side` +1 kicks with the left leg, -1 with the right. */
function kickPose(p, ctx, side) {
  const K = side > 0 ? "L" : "R";
  const P = side > 0 ? "R" : "L";
  const wind = beat(ctx.t, 0.0, 0.34);
  const snap = beat(ctx.t, 0.28, 0.72);
  p[`hip${K}X`] = -0.30 * wind + 1.55 * snap;
  p[`kne${K}`] = 1.05 * wind + 0.9 * Math.max(0, wind - snap) + 0.10;
  p[`ank${K}X`] = -0.35 * snap;
  // Plant leg absorbs the load and the body counter-rotates.
  p[`kne${P}`] = 0.12 + 0.35 * snap;
  p[`hip${P}X`] = 0.10 * snap;
  p[`ank${P}X`] = 0.18 * snap;
  p.chestX = -0.26 * snap;
  p.spineX = -0.10 * snap;
  p.pelvisY = -side * 0.18 * snap;
  p.chestY = side * 0.24 * snap;
  p[`sho${P}X`] = 0.95 * snap;             // opposite arm drives forward
  p[`sho${K}X`] = -0.65 * snap;
  p[`sho${K}Z`] = 0.12 + 0.45 * snap;
  p.elbL = 0.6; p.elbR = 0.6;
  p.gripL = 0.7; p.gripR = 0.7;
  p.headX = 0.10 * snap;
}

/** 90-degree pivot built from two shuffle steps. */
function turnStep(p, ctx, dir) {
  const theta = ((ctx.elapsed / 0.55) % 1) * TAU;
  p.hipRX = 0.26 * Math.cos(theta); p.hipLX = -0.26 * Math.cos(theta);
  p.kneR = 0.10 + 0.60 * bump(theta, 4.2, 1.1);
  p.kneL = 0.10 + 0.60 * bump(theta + Math.PI, 4.2, 1.1);
  p.ankRX = -0.18 * bump(theta, 3.6, 0.8);
  p.ankLX = -0.18 * bump(theta + Math.PI, 3.6, 0.8);
  p.pelvisZ = 0.04 * Math.sin(theta);
  p.pelvisY = dir * 0.14;
  p.chestY = dir * 0.20;
  p.headY = dir * 0.35;
  p.shoRX = -0.30 * Math.cos(theta); p.shoLX = 0.30 * Math.cos(theta);
  p.shoLZ = 0.16; p.shoRZ = 0.16;
  p.elbL = 0.4; p.elbR = 0.4;
  // Bell-shaped rate integrating to exactly 90° over the motion's 2.2 s.
  ctx.yawRate = dir * ((Math.PI / 2) / 2.2) * (Math.PI / 2) * Math.sin(Math.PI * ctx.t);
}

/** Lateral shuffle: lead foot out, trailing foot follows. */
function sideStep(p, ctx, dir) {
  const theta = ((ctx.elapsed / 0.7) % 1) * TAU;
  const lead = dir > 0 ? "L" : "R";
  const trail = dir > 0 ? "R" : "L";
  const outPhase = Math.max(0, Math.sin(theta));
  const inPhase = Math.max(0, -Math.sin(theta));
  p[`hip${lead}Z`] = 0.40 * outPhase;
  p[`kne${lead}`] = 0.08 + 0.45 * outPhase;
  p[`hip${trail}Z`] = 0.34 * inPhase;
  p[`kne${trail}`] = 0.08 + 0.40 * inPhase;
  p.pelvisZ = dir * 0.05 * Math.sin(theta);
  p.spineZ = -dir * 0.06 * Math.sin(theta);
  p.shoLZ = 0.30; p.shoRZ = 0.30;
  p.elbL = 0.35; p.elbR = 0.35;
  p.headY = dir * 0.35;
  p.chestY = dir * 0.12;
  ctx.strafe = dir * 0.42;
}

export { MOTION_FN, STAND_HIP_Y };
