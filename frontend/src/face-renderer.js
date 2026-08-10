// ============================================================
// LED dot-matrix robot face — the robot's only facial display.
//
// Extracted from main.js so there is exactly ONE face in the system:
// the physical display device (face.html) and the head of the 3D
// humanoid in the simulator render from this same code, with the same
// spring state machine, so they can never drift apart.
//
// Usage:
//   const led = new LedFace(canvas);                 // DOM canvas, CSS-sized
//   const led = new LedFace(canvas, { fixedSize: true }); // offscreen texture
//   led.render({ expression, speaking, awake, listening, level });
// ============================================================

export const EXPRESSIONS = [
  "neutral", "happy", "excited", "curious",
  "thinking", "surprised", "sad", "love", "sleepy",
  "angry", "confused", "cheeky", "bored", "scared", "sassy",
];

// Per-expression target shape params. Anything not listed here falls back to
// a near neighbour below (excited/sassy are tuned variants of happy/cheeky).
export const EXPR_PARAMS = {
  neutral:     { curve: 0.35, eyeCurve: 0.0,  eyeScale: 1.0,  base: 0.05, gazeX: 0.0,  gazeY: 0.0,  browH: 0.0,  browA: 0.0,  tilt: 0.0,   aMouth: 0.0,  aBrowH: 0.0, aEyeScale: 0.0,  jitter: 1.0, intensity: 0.6, r: 52,  g: 222, b: 244, browAlpha: 0.0 },
  happy:       { curve: 1.0,  eyeCurve: 0.6,  eyeScale: 1.15, base: 0.12, gazeX: 0.0,  gazeY: 0.0,  browH: 0.0,  browA: 0.0,  tilt: 0.0,   aMouth: 0.0,  aBrowH: 0.0, aEyeScale: 0.0,  jitter: 1.5, intensity: 1.0, r: 253, g: 167, b: 68,  browAlpha: 0.0 },
  excited:     { curve: 1.0,  eyeCurve: 0.5,  eyeScale: 1.3,  base: 0.28, gazeX: 0.0,  gazeY: 0.05, browH: 0.35, browA: 0.0,  tilt: 0.0,   aMouth: 0.0,  aBrowH: 0.0, aEyeScale: 0.0,  jitter: 2.4, intensity: 1.0, r: 255, g: 138, b: 60,  browAlpha: 1.0 },
  curious:     { curve: 0.45, eyeCurve: 0.2,  eyeScale: 1.1,  base: 0.06, gazeX: 0.28, gazeY: 0.1,  browH: 0.2,  browA: 0.0,  tilt: 0.1,   aMouth: 0.0,  aBrowH: 0.2, aEyeScale: 0.0,  jitter: 1.1, intensity: 0.7, r: 87,  g: 219, b: 210, browAlpha: 1.0 },
  thinking:    { curve: 0.1,  eyeCurve: -0.1, eyeScale: 0.9,  base: 0.03, gazeX: 0.36, gazeY: -0.2, browH: -0.1, browA: 0.1,  tilt: -0.05, aMouth: 0.0,  aBrowH: 0.0, aEyeScale: 0.0,  jitter: 0.8, intensity: 0.5, r: 43,  g: 212, b: 238, browAlpha: 0.0 },
  surprised:   { curve: 0.1,  eyeCurve: 0.0,  eyeScale: 1.45, base: 0.55, gazeX: 0.0,  gazeY: 0.2,  browH: 0.5,  browA: 0.1,  tilt: 0.0,   aMouth: 0.0,  aBrowH: 0.0, aEyeScale: 0.0,  jitter: 1.4, intensity: 1.0, r: 223, g: 210, b: 144, browAlpha: 1.0 },
  sad:         { curve: -0.7, eyeCurve: -0.6, eyeScale: 0.95, base: 0.04, gazeX: 0.0,  gazeY: -0.3, browH: 0.0,  browA: 0.0,  tilt: 0.05,  aMouth: 0.0,  aBrowH: 0.0, aEyeScale: 0.0,  jitter: 0.6, intensity: 0.3, r: 23,  g: 159, b: 232, browAlpha: 0.0 },
  love:        { curve: 0.85, eyeCurve: 0.7,  eyeScale: 1.05, base: 0.08, gazeX: 0.0,  gazeY: 0.0,  browH: 0.0,  browA: 0.0,  tilt: 0.0,   aMouth: 0.0,  aBrowH: 0.0, aEyeScale: 0.0,  jitter: 1.0, intensity: 0.8, r: 246, g: 76,  b: 161, browAlpha: 0.0 },
  sleepy:      { curve: 0.2,  eyeCurve: 0.3,  eyeScale: 0.55, base: 0.03, gazeX: 0.0,  gazeY: -0.1, browH: 0.0,  browA: 0.0,  tilt: 0.0,   aMouth: 0.0,  aBrowH: 0.0, aEyeScale: 0.0,  jitter: 0.3, intensity: 0.2, r: 25,  g: 189, b: 230, browAlpha: 0.0 },
  angry:       { curve: -0.2, eyeCurve: -0.4, eyeScale: 0.9,  base: 0.0,  gazeX: 0.0,  gazeY: 0.0,  browH: -0.3, browA: -0.4, tilt: 0.0,   aMouth: 0.0,  aBrowH: 0.0, aEyeScale: 0.0,  jitter: 1.5, intensity: 1.0, r: 250, g: 56,  b: 72,  browAlpha: 1.0 },
  confused:    { curve: 0.1,  eyeCurve: -0.1, eyeScale: 1.0,  base: 0.05, gazeX: -0.1, gazeY: 0.0,  browH: 0.0,  browA: 0.0,  tilt: 0.15,  aMouth: -0.1, aBrowH: 0.4, aEyeScale: 0.1,  jitter: 1.2, intensity: 0.7, r: 49,  g: 219, b: 242, browAlpha: 1.0 },
  cheeky:      { curve: 0.6,  eyeCurve: 0.4,  eyeScale: 0.95, base: 0.05, gazeX: 0.1,  gazeY: 0.0,  browH: 0.0,  browA: 0.0,  tilt: -0.1,  aMouth: 0.4,  aBrowH: 0.3, aEyeScale: -0.1, jitter: 1.1, intensity: 0.8, r: 234, g: 197, b: 87,  browAlpha: 1.0 },
  sassy:       { curve: 0.5,  eyeCurve: 0.35, eyeScale: 0.9,  base: 0.05, gazeX: 0.34, gazeY: 0.0,  browH: 0.25, browA: -0.2, tilt: -0.14, aMouth: 0.5,  aBrowH: 0.5, aEyeScale: -0.12, jitter: 1.0, intensity: 0.85, r: 232, g: 120, b: 190, browAlpha: 1.0 },
  bored:       { curve: 0.1,  eyeCurve: 0.0,  eyeScale: 0.75, base: 0.0,  gazeX: 0.0,  gazeY: 0.0,  browH: 0.0,  browA: 0.0,  tilt: 0.0,   aMouth: 0.0,  aBrowH: 0.0, aEyeScale: 0.0,  jitter: 0.2, intensity: 0.3, r: 55,  g: 158, b: 190, browAlpha: 0.0 },
  scared:      { curve: -0.3, eyeCurve: -0.1, eyeScale: 1.3,  base: 0.2,  gazeX: 0.0,  gazeY: -0.1, browH: 0.4,  browA: 0.2,  tilt: 0.0,   aMouth: 0.0,  aBrowH: 0.0, aEyeScale: 0.0,  jitter: 3.0, intensity: 1.0, r: 53,  g: 143, b: 233, browAlpha: 1.0 },
};

function spring(p, t, v, k, d) {
  const f = (t - p) * k - v * d;
  v += f;
  p += v;
  return { p, v };
}

export class LedFace {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{fixedSize?: boolean, background?: string}} opts
   *   fixedSize — skip CSS/devicePixelRatio sizing and draw straight into
   *   canvas.width/height. Required for an offscreen canvas used as a WebGL
   *   texture, which has no layout box to measure.
   */
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.fixedSize = !!opts.fixedSize;
    this.background = opts.background ?? "#050505";
    this.f = {
      eyeOpen: 1, vEyeOpen: 0,
      mouthOpen: 0, vMouthOpen: 0,
      curve: 0.5, vCurve: 0,
      eyeCurve: 0, vEyeCurve: 0,
      eyeScale: 1, vEyeScale: 0,
      gazeX: 0, vGazeX: 0,
      gazeY: 0, vGazeY: 0,
      browH: 0, vBrowH: 0,
      browA: 0, vBrowA: 0,
      tilt: 0, vTilt: 0,
      aMouth: 0, vAMouth: 0,
      aEyeScale: 0, vAEyeScale: 0,
      aBrowH: 0, vABrowH: 0,
      intensity: 0.5, vIntensity: 0,
      r: 52, vR: 0,
      g: 222, vG: 0,
      b: 244, vB: 0,
      browAlpha: 0, vBrowAlpha: 0,
      blinkUntil: 0,
      nextBlink: 0,
      saccadeX: 0, saccadeY: 0, saccadeTime: 0,
    };
  }

  /**
   * @param {{expression?: string, speaking?: boolean, awake?: boolean,
   *          listening?: boolean, level?: number}} s
   * @returns {boolean} true when a frame was drawn (false = canvas has no size yet)
   */
  render(s = {}) {
    const canvas = this.canvas;
    if (!canvas) return false;

    let W, H, dpr = 1;
    if (this.fixedSize) {
      W = canvas.width;
      H = canvas.height;
      if (W < 2 || H < 2) return false;
    } else {
      const rect = canvas.getBoundingClientRect();
      W = Math.round(rect.width);
      H = Math.round(rect.height);
      if (W < 2 || H < 2) return false;
      dpr = window.devicePixelRatio || 1;
      if (canvas.width !== W * dpr || canvas.height !== H * dpr) {
        canvas.width = W * dpr;
        canvas.height = H * dpr;
      }
    }

    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = this.background;
    ctx.fillRect(0, 0, W, H);

    const face = this.f;
    const expression = EXPR_PARAMS[s.expression] ? s.expression : "neutral";
    const p = EXPR_PARAMS[expression];
    const now = performance.now();
    const asleep = s.awake === false;
    const listening = !!s.listening;

    // Layered idle motion
    const t = now / 1000;
    const jit = asleep ? 0 : p.jitter;
    const breath = Math.sin(t * 1.5) * 0.03 * jit;
    const driftX = Math.sin(t * 0.8) * 0.08 * jit;
    const driftY = Math.cos(t * 1.1) * 0.08 * jit;

    // Occasional saccades
    if (!face.saccadeTime || now > face.saccadeTime) {
      face.saccadeX = (Math.random() - 0.5) * 0.2 * jit;
      face.saccadeY = (Math.random() - 0.5) * 0.2 * jit;
      face.saccadeTime = now + 1000 + Math.random() * 3000;
    }
    const sacProgress = Math.max(0, 1 - (now - (face.saccadeTime - 1000)) / 200);
    const sacX = face.saccadeX * sacProgress;
    const sacY = face.saccadeY * sacProgress;

    const targetGazeX = p.gazeX + driftX + sacX;
    const targetGazeY = p.gazeY + driftY + sacY;
    const eyeScaleT = (asleep ? 0.9 : p.eyeScale) * (listening ? 1.08 : 1) + breath;

    const kFast = 0.1, dFast = 0.4;
    const kSlow = 0.05, dSlow = 0.3;

    let res;
    res = spring(face.curve, p.curve, face.vCurve, kFast, dFast); face.curve = res.p; face.vCurve = res.v;
    res = spring(face.eyeCurve, p.eyeCurve, face.vEyeCurve, kFast, dFast); face.eyeCurve = res.p; face.vEyeCurve = res.v;
    res = spring(face.eyeScale, eyeScaleT, face.vEyeScale, kSlow, dSlow); face.eyeScale = res.p; face.vEyeScale = res.v;
    res = spring(face.gazeX, targetGazeX, face.vGazeX, kFast, dFast); face.gazeX = res.p; face.vGazeX = res.v;
    res = spring(face.gazeY, targetGazeY, face.vGazeY, kFast, dFast); face.gazeY = res.p; face.vGazeY = res.v;
    res = spring(face.browH, p.browH, face.vBrowH, kFast, dFast); face.browH = res.p; face.vBrowH = res.v;
    res = spring(face.browA, p.browA, face.vBrowA, kFast, dFast); face.browA = res.p; face.vBrowA = res.v;
    res = spring(face.tilt, p.tilt, face.vTilt, 0.08, 0.4); face.tilt = res.p; face.vTilt = res.v;
    res = spring(face.aMouth, p.aMouth, face.vAMouth, kFast, dFast); face.aMouth = res.p; face.vAMouth = res.v;
    res = spring(face.aEyeScale, p.aEyeScale, face.vAEyeScale, kFast, dFast); face.aEyeScale = res.p; face.vAEyeScale = res.v;
    res = spring(face.aBrowH, p.aBrowH, face.vABrowH, kFast, dFast); face.aBrowH = res.p; face.vABrowH = res.v;
    res = spring(face.intensity, p.intensity, face.vIntensity, kSlow, dSlow); face.intensity = res.p; face.vIntensity = res.v;
    res = spring(face.r, p.r, face.vR, kSlow, dSlow); face.r = res.p; face.vR = res.v;
    res = spring(face.g, p.g, face.vG, kSlow, dSlow); face.g = res.p; face.vG = res.v;
    res = spring(face.b, p.b, face.vB, kSlow, dSlow); face.b = res.p; face.vB = res.v;
    res = spring(face.browAlpha, p.browAlpha, face.vBrowAlpha, kFast, dFast); face.browAlpha = res.p; face.vBrowAlpha = res.v;

    if (!asleep && now > face.nextBlink) {
      face.blinkUntil = now + 110 + (Math.random() < 0.1 ? 100 : 0);
      face.nextBlink = now + 2600 + Math.random() * 3600;
    }
    const eyeOpenT = asleep ? 0.12 : (now < face.blinkUntil ? (Math.random() < 0.2 ? 0.3 : 0.06) : 1);
    res = spring(face.eyeOpen, eyeOpenT, face.vEyeOpen, 0.4, 0.5); face.eyeOpen = res.p; face.vEyeOpen = res.v;

    // Mouth: driven by the live speech level when we have one, otherwise a
    // synthetic flap so the face still reads as "talking".
    const speechLevel = s.speaking
      ? Math.max(Number(s.level) || 0, Math.sin(now / 70) * 0.25 + 0.25)
      : 0;
    const mouthT = asleep ? 0 : Math.max(p.base, speechLevel);
    res = spring(face.mouthOpen, mouthT, face.vMouthOpen, 0.3, 0.6); face.mouthOpen = res.p; face.vMouthOpen = res.v;

    // ---- dynamic overrides ----
    let dynamicEyeScale = face.eyeScale;
    if (expression === "love") {
      const beat = (now % 1000) / 1000;
      if (beat < 0.15) {
        dynamicEyeScale += Math.sin((beat / 0.15) * Math.PI) * 0.15;
      } else if (beat > 0.2 && beat < 0.35) {
        dynamicEyeScale += Math.sin(((beat - 0.2) / 0.15) * Math.PI) * 0.1;
      }
    }

    let eyeRollX = 0, eyeRollY = 0;
    if (expression === "bored") {
      const roll = (now % 4000) / 4000;
      if (roll < 0.15) {
        const q = roll / 0.15;
        eyeRollX = -0.8 * q;
        eyeRollY = -0.8 * q;
      } else if (roll < 0.4) {
        const q = (roll - 0.15) / 0.25;
        eyeRollX = -0.8 + 1.6 * q;
        eyeRollY = -0.8 - 0.2 * Math.sin(q * Math.PI);
      } else if (roll < 0.5) {
        const q = (roll - 0.4) / 0.1;
        eyeRollX = 0.8 * (1 - q);
        eyeRollY = -0.8 * (1 - q);
      }
    }

    // ---- geometry ----
    const TAU = Math.PI * 2;
    const u = Math.min(W, H);
    const cx = W / 2, cy = H / 2;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(face.tilt);
    ctx.translate(-cx, -cy);

    const eyeDX = u * 0.2;
    const eyeY = cy - u * 0.12 + (face.gazeY + eyeRollY) * u * 0.05;
    const gazePx = (face.gazeX + eyeRollX) * u * 0.04;
    const mouthY = cy + u * 0.16, mw = u * 0.24;

    const baseIntensity = Math.max(0.1, Math.min(1.0, face.intensity));
    const rC = Math.max(0, Math.min(255, Math.round(face.r)));
    const gC = Math.max(0, Math.min(255, Math.round(face.g)));
    const bC = Math.max(0, Math.min(255, Math.round(face.b)));
    const rgbStr = `${rC}, ${gC}, ${bC}`;

    const pulse = 1.0 + breath * 2.0;
    const finalAlpha = Math.min(1, baseIntensity * pulse);

    const eyeLit = (px, py, side) => {
      const scale = dynamicEyeScale + (side > 0 ? face.aEyeScale : -face.aEyeScale);
      const eyeRx = u * 0.115 * scale;
      const eyeRy = u * 0.125 * scale * Math.max(0.08, face.eyeOpen);
      const ecx = cx + side * eyeDX + gazePx;
      const X = px - ecx, Y = py - eyeY;

      if (expression === "love") {
        // Heart: (x^2 + y^2 - 1)^3 - x^2 * y^3 <= 0
        const nx = (X / (u * 0.115 * scale)) * 1.25;
        const ny = (-Y / (u * 0.115 * scale)) * 1.25 + 0.2;
        const eq = Math.pow(nx * nx + ny * ny - 1, 3) - nx * nx * ny * ny * ny;
        return eq <= 0;
      }

      if ((X / eyeRx) ** 2 + (Y / eyeRy) ** 2 > 1) return false;
      if (Math.abs(face.eyeCurve) > 0.05 && face.eyeOpen > 0.4) {
        const off = face.eyeCurve * eyeRy * 1.1;
        if ((X / eyeRx) ** 2 + ((Y - off) / eyeRy) ** 2 <= 1) return false;
      }
      return true;
    };

    const browLit = (px, py, side) => {
      if (face.eyeOpen < 0.2 || face.browAlpha < 0.01) return false;
      const h = face.browH + (side > 0 ? face.aBrowH : -face.aBrowH);
      const browY = eyeY - u * 0.15 - h * u * 0.1;
      const ecx = cx + side * eyeDX + gazePx;
      const X = px - ecx, Y = py - browY;
      const ang = side * face.browA;
      const rX = X * Math.cos(-ang) - Y * Math.sin(-ang);
      const rY = X * Math.sin(-ang) + Y * Math.cos(-ang);
      return Math.abs(rX) < u * 0.12 && Math.abs(rY) < u * 0.015;
    };

    const mouthLit = (px, py) => {
      const X = px - cx;
      if (Math.abs(X) > mw) return false;
      const q = X / mw;
      const asymOffset = q * face.aMouth * (u * 0.05);
      const yc = mouthY + face.curve * (u * 0.075) * (1 - q * q) - asymOffset;
      const taper = Math.sqrt(Math.max(0, 1 - q * q));
      const half = (u * 0.017 + face.mouthOpen * u * 0.1) * (0.4 + 0.6 * taper);
      return Math.abs(py - yc) <= half;
    };

    const cell = Math.max(6, Math.round(u / 45));
    const rDim = cell * 0.14, rLit = cell * 0.45;
    const lit = [];

    ctx.fillStyle = `rgba(${rgbStr}, ${0.05 * finalAlpha})`;
    for (let py = 0; py < H; py += cell) {
      for (let px = 0; px < W; px += cell) {
        if (eyeLit(px, py, -1) || eyeLit(px, py, 1) || mouthLit(px, py) || browLit(px, py, -1) || browLit(px, py, 1)) {
          lit.push(px, py);
        } else {
          ctx.beginPath();
          ctx.arc(px, py, rDim, 0, TAU);
          ctx.fill();
        }
      }
    }

    ctx.shadowColor = `rgba(${rgbStr}, ${finalAlpha})`;
    ctx.shadowBlur = cell * 0.75;
    ctx.fillStyle = `rgba(${rgbStr}, ${finalAlpha})`;
    for (let i = 0; i < lit.length; i += 2) {
      ctx.beginPath();
      ctx.arc(lit[i], lit[i + 1], rLit, 0, TAU);
      ctx.fill();
    }
    ctx.shadowBlur = 0;
    ctx.restore();
    return true;
  }
}
