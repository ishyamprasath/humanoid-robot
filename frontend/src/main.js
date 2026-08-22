// ============================================================
// Robot cognitive core — browser-native.
//
// The browser IS the robot's head: getUserMedia camera = eyes
// (native ~30 fps on screen, feeding in-browser face recognition),
// Ultravox = ears + voice over WebRTC, with instant barge-in.
//
// TWO brains, one tool dispatch:
//   ultravox — realtime speech-to-speech. The good one.
//   nvidia   — browser SpeechRecognition + NVIDIA chat (real tool calling) +
//              browser speechSynthesis. Turn-based, but needs no Ultravox quota.
//
// ROBOT_MODE in .env picks one, or "auto" tries Ultravox and falls back to
// nvidia when the call can't be created (an expired subscription is the usual
// reason). The fallback is announced on screen — Gemini Live and the old
// local-LLM mode were removed precisely because a SILENT switch between
// pipelines made a failure in one look like a bug in another.
//
// Tool calls go to two bodies, from whichever brain is running:
//   set_expression                 → the LED face on this screen
//   perform_motion / stop_motion   → the 3D humanoid in simulation.html
// This is a pure-simulation build; the physical ESP32 servo arm is gone.
// ============================================================

import {
  CAMERA_HFOV, MAX_RETRIES, REGREET_COOLDOWN_MS,
  RETRY_DELAY_MS, ROOM_HALF_METERS as ROOM_HALF,
  SYSTEM_PROMPT, ULTRAVOX_MODEL, VOICE_NAME,
} from "./config.js";
import { FaceEngine } from "./faces.js";
import { PeopleStore } from "./people-store.js";
import { Robot } from "./robot.js";
import { buildTools } from "./tools.js";
import { SpeakerPlayer } from "./audio.js";
import { relay } from "./relay.js";
import { LedFace, EXPRESSIONS as EXPRESSION_LIST } from "./face-renderer.js";
import { MOTION_BY_ID, normalizeMotion } from "./motions.js";
import { inferExpression, inferListeningExpression } from "./sentiment.js";
import { UltravoxSession } from "ultravox-client";

relay.connect();

relay.on('display_mode', (payload) => {
    if (!payload.mode) return;
    // Only the standalone face device has face/camera/split layouts. This used
    // to assign className outright, which on the combined /robot page deleted
    // "sim-app combo-app" and collapsed the entire split layout the moment
    // anyone touched the dashboard's display-mode buttons.
    const b = document.body;
    if (!b.classList.contains("face-app")) return;
    b.classList.remove("mode-face", "mode-camera", "mode-split");
    b.classList.add(`mode-${payload.mode}`);
});
relay.on('power', (payload) => {
    // Power OFF is unconditional. The old guard skipped the request whenever the
    // dashboard and the face disagreed about the current state, which is exactly
    // when you press Power Off — so a live Ultravox call could survive it and
    // keep talking. If anyone asks to stop, stop.
    if (!payload.on) powerOff();
    else if (!state.powerOn) powerOn();
});
relay.on('mute', (payload) => {
    if (state.muted !== payload.muted) els.muteBtn.click();
});
async function handleUserText(text) {
    if (!text || !text.trim()) return;
    const utterance = text.trim();
    if (!state.powerOn) {
        await powerOn();
    }
    transcriptSet("user", utterance);
    userLine = null;
    autoExpressFromUser(utterance);
    postLog("conversation", { role: "user", text: utterance });
    
    // Feed into NVIDIA brain history and trigger reasoning + tools + TTS speech
    nvHistory.push({ role: "user", content: utterance });
    if (nvRec) { try { nvRec.stop(); } catch (e) {} }
    nvTurn(sessionGen);
}

relay.on('text', (payload) => {
    if (payload.text) {
        handleUserText(payload.text);
    }
});

relay.on('set_cam_ip', (payload) => {
    if (payload?.url) {
        esp32CamDirectUrl = payload.url;
        esp32CamMode = true;
        startCameraEsp32();
    }
});

// Dashboard / simulator test buttons — same code paths the model calls, so a
// manual test proves the real thing rather than a parallel shortcut.
relay.on('test_motion', (payload) => {
    executeBodyTool("perform_motion", { motion: payload.motion });
});
relay.on('motion', (payload) => {
    // Fired by the simulator's own palette; mirror it into the action log.
    if (payload?.source === "sim" && payload.motion) {
        state.motion = payload.motion;
        logAction(`body → ${payload.motion} (from simulator)`);
        hudShowGesture(motionLabel(payload.motion), payload.motion === "stand" ? null : "running");
    }
});
relay.on('expression', (payload) => {
    if (payload?.source === "sim" && payload.emotion) setExpression(payload.emotion);
});
// Manual override from the dashboard. Goes through setExpression so it lands in
// the action log and gets the same 7-second priority over auto-inference that a
// deliberate tool call does.
relay.on('set_expression', (payload) => {
    if (payload?.emotion) setExpression(payload.emotion);
});
// The camera pane on the display page is toggled from the dashboard, since the
// display itself has no controls.
relay.on('show_camera', (payload) => {
    const pane = document.getElementById("cameraContainer");
    if (pane) pane.classList.toggle("show", !!payload?.on);
});

// A simulator window can open long after the conversation started. Re-announce
// so it doesn't sit there showing "idle" while the robot is mid-sentence.
relay.on('sim_hello', () => {
    // Reloading the page briefly leaves the OLD instance connected, and it used
    // to answer this hello with its retained pose — so a freshly loaded window
    // inherited a motion and expression from a session that had already ended.
    // A powered-off device now always answers with a neutral snapshot.
    if (!state.powerOn) {
        relay.publish("status", { state: "offline", detail: "" });
        relay.publish("expression", { emotion: "neutral" });
        relay.publish("motion", { motion: "stand" });
        relay.publish("speaking", { speaking: false, level: 0 });
        return;
    }
    relay.publish("status", { state: "online", detail: "" });
    relay.publish("expression", { emotion: state.expression });
    relay.publish("motion", { motion: state.motion });
    relay.publish("speaking", { speaking: state.speaking, level: currentVolume });
});

// WebRTC Streaming to Control Dashboard
let rtcPeerConnection = null;

async function initWebRTCSender() {
    if (rtcPeerConnection) rtcPeerConnection.close();
    rtcPeerConnection = new RTCPeerConnection({
        iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
    });

    rtcPeerConnection.onicecandidate = (e) => {
        if (e.candidate) relay.publish('webrtc_ice_face', { candidate: e.candidate });
    };

    if (camStream) {
        camStream.getTracks().forEach(track => {
            if (track.kind === 'video') {
                const sender = rtcPeerConnection.addTrack(track, camStream);
                const params = sender.getParameters();
                if (!params.encodings) params.encodings = [{}];
                params.encodings[0].maxFramerate = 15;
                params.encodings[0].maxBitrate = 500000;
                sender.setParameters(params).catch(e => console.warn('WebRTC setParameters failed:', e));
            }
        });
    }

    try {
        const offer = await rtcPeerConnection.createOffer();
        await rtcPeerConnection.setLocalDescription(offer);
        relay.publish('webrtc_offer', { offer });
    } catch (e) {
        console.error('WebRTC offer error:', e);
    }
}

relay.on('webrtc_request', () => {
    if (camStream) initWebRTCSender();
});

relay.on('webrtc_answer', async (payload) => {
    if (rtcPeerConnection && payload.answer) {
        try { await rtcPeerConnection.setRemoteDescription(new RTCSessionDescription(payload.answer)); } 
        catch (e) { console.error('WebRTC answer error:', e); }
    }
});

relay.on('webrtc_ice_control', async (payload) => {
    if (rtcPeerConnection && payload.candidate) {
        try { await rtcPeerConnection.addIceCandidate(new RTCIceCandidate(payload.candidate)); } 
        catch (e) { console.error('WebRTC ice error:', e); }
    }
});

const $ = (id) => document.getElementById(id);
const els = {
  powerBtn: $("powerBtn"), muteBtn: $("muteBtn"),
  statusPill: $("statusPill"), statusText: $("statusText"),
  linkPill: $("linkPill"), linkText: $("linkText"),
  cameraFeed: $("cameraFeed"), cameraOverlay: $("cameraOverlay"), cameraIdle: $("cameraIdle"),
  robotFace: $("robotFace"), speakingDot: $("speakingDot"),
  simCanvas: $("simCanvas"),
  transcript: $("transcript"), textInput: $("textInput"), textSend: $("textSend"),
  taskList: $("taskList"), actionLog: $("actionLog"),
  coordWorld: $("coordWorld"), coordHeading: $("coordHeading"),
  coordCam: $("coordCam"), coordWorldTarget: $("coordWorldTarget"),
  statGripper: $("statGripper"), statCurrentTask: $("statCurrentTask"),
  statVisitor: $("statVisitor"),
  hudGesture: $("hudGesture"),
};

// ----------------------------------------------------------
// Local render state (pose eased toward robot-model targets)
// ----------------------------------------------------------
const state = {
  powerOn: false,
  muted: false,
  target: { x: 0, y: 0, heading: Math.PI / 2 },
  shown: { x: 0, y: 0, heading: Math.PI / 2 },
  gripper: "open",
  lookTarget: null,
  tasks: [],
  trail: [{ x: 0, y: 0 }],
  visitor: null,   // null | "unknown" | person name
  speaking: false, // robot voice active (drives the mouth)
  expression: "neutral", // model-set emotion; the LED face eases toward it
  motion: "stand", // whole-body motion currently running in the simulator
};

// The LED face is rendered by the SAME class the simulator uses for the
// humanoid's head, so the two screens can never drift apart.
const ledFace = new LedFace(els.robotFace);

// Clean up hot-reloaded stale instances
if (window.activeUltravoxSession) {
    console.log("🔌 Leaving stale hot-reloaded Ultravox call...");
    try { window.activeUltravoxSession.leaveCall(); } catch(e){}
    window.activeUltravoxSession = null;
}

let session = null;
// Held separately from `session` so a call that is still inside joinCall() when
// Power Off lands can still be left — that race is what kept the robot talking.
let lastUvSession = null;
let player = null;
let sessionGen = 0;        // guards stale callbacks after power-off
let brainName = "none";    // "ultravox" | "nvidia" | "none"

let camStream = null;
let esp32CamMode = false;  // true when ESP32-CAM is configured on the server
let retries = 0;
let userLine = null, botLine = null;

let currentSessionId = null;
const lastTaskStatuses = new Map();

// Live speech level (0..1) tapped from the Ultravox downlink — drives the
// mouth on both this face and the simulator's head.
let currentVolume = 0;

async function postLog(type, content) {
  if (!currentSessionId) return;
  try {
    await fetch(`/api/log/${type}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: currentSessionId,
        timestamp: Date.now(),
        content,
      }),
    });
  } catch (e) {
    console.error("Failed to post log:", e);
  }
}

// ----------------------------------------------------------
// Status / logs / transcript
// ----------------------------------------------------------
function setStatus(st, detail = "") {
  els.statusPill.dataset.state = st;
  els.statusText.textContent =
    st === "online" ? "Online" :
    st === "connecting" ? "Connecting…" :
    st === "error" ? (detail || "Error") : "Offline";
  state.powerOn = st === "online" || st === "connecting";
  els.powerBtn.textContent = state.powerOn ? "Power off" : "Power on";
  // Both classes are toggled: leaving `primary` on while adding `danger` let
  // the accent style win, so the button never actually looked armed.
  els.powerBtn.classList.toggle("danger", state.powerOn);
  els.powerBtn.classList.toggle("primary", !state.powerOn);
  relay.publish("status", { state: st, detail });
}

function setMedia(up, label) {
  els.linkPill.dataset.state = up ? "online" : "error";
  els.linkText.textContent = label;
}

function logAction(text) {
  const div = document.createElement("div");
  div.className = "line";
  div.textContent = `${new Date().toLocaleTimeString([], { hour12: false })} · ${text}`;
  els.actionLog.appendChild(div);
  els.actionLog.scrollTop = els.actionLog.scrollHeight;
  while (els.actionLog.children.length > 300) els.actionLog.removeChild(els.actionLog.firstChild);
  relay.publish("log", { kind: "action", text });
}

function newLine(who, cls) {
  const div = document.createElement("div");
  div.className = `line ${cls}`;
  const b = document.createElement("b");
  b.textContent = `${who}: `;
  div.appendChild(b);
  const span = document.createElement("span");
  div.appendChild(span);
  els.transcript.appendChild(div);
  return span;
}
function transcriptDelta(role, text) {
  let isNew = false;
  if (role === "user") {
    if (!userLine) { userLine = newLine("You", "user"); isNew = true; }
    userLine.textContent += text;
    relay.publish("transcript", { role, text: userLine.textContent, isNew });
  } else {
    if (!botLine) { botLine = newLine("Robot", "bot"); isNew = true; }
    botLine.textContent += text;
    relay.publish("transcript", { role, text: botLine.textContent, isNew });
  }
  els.transcript.scrollTop = els.transcript.scrollHeight;
}

function transcriptSet(role, text) {
  let isNew = false;
  if (role === "user") {
    if (!userLine) { userLine = newLine("You", "user"); isNew = true; }
    userLine.textContent = text;
    relay.publish("transcript", { role, text: userLine.textContent, isNew });
  } else {
    if (!botLine) { botLine = newLine("Robot", "bot"); isNew = true; }
    botLine.textContent = text;
    relay.publish("transcript", { role, text: botLine.textContent, isNew });
  }
  els.transcript.scrollTop = els.transcript.scrollHeight;
}

// ----------------------------------------------------------
// Robot world model
// ----------------------------------------------------------
const robot = new Robot({
  onAction: (name, args, result) => {
    const ok = result.status === "success";
    logAction(`${ok ? "⚡" : "✋"} ${name} ${ok ? JSON.stringify(args) : "REJECTED: " + (result.reason || "")}`);
    
    // Log tool action to server
    postLog("action", {
      type: ok ? "call" : "error",
      message: `${name}(${JSON.stringify(args)}) -> ${ok ? "success" : "rejected: " + (result.reason || "")}`
    });

    // Log task event to server if this is execute_task and success
    if (name === "execute_task" && ok) {
      const msg = `Task ${result.task_id} (${args.task_type}): "${args.description}" - priority: ${args.priority || "normal"}`;
      postLog("task", {
        event: "created",
        message: msg
      });
      relay.publish("log", { kind: "task", text: `[CREATED] ${msg}` });
    }
  },
  onState: (snap) => {
    const p = snap.pose;
    state.target.x = p.x;
    state.target.y = p.y;
    state.target.heading = (p.heading_deg * Math.PI) / 180;
    state.gripper = snap.gripper;
    state.tasks = snap.tasks;
    if (snap.look_target) {
      state.lookTarget = { ...snap.look_target, shownUntil: performance.now() + 6000 };
    }
    renderTasks();
    renderHud();

    // Check for task status changes
    for (const t of snap.tasks) {
      const prev = lastTaskStatuses.get(t.id);
      if (prev !== t.status) {
        lastTaskStatuses.set(t.id, t.status);
        if (prev) { // only log changes, not initial state
          const msg = `Task ${t.id} (${t.type}) status changed from "${prev}" to "${t.status}"`;
          postLog("task", {
            event: "status_change",
            message: msg
          });
          relay.publish("log", { kind: "task", text: `[STATUS] ${msg}` });
        }
      }
    }
  },
});

// ----------------------------------------------------------
// Face memory — who is in front of me, and what do I know?
// (in-browser recognition, IndexedDB memory — no cloud)
// ----------------------------------------------------------
const peopleStore = new PeopleStore();
const lastGreeted = new Map(); // name -> last proactive-greeting timestamp

const faceEngine = new FaceEngine({
  store: peopleStore,
  onLog: logAction,
  onFaceBox: (box) => { state.faceBox = box; },
  onPersonChange: (who) => { handlePersonChange(who); },
});

function timeOfDay() {
  const h = new Date().getHours();
  return h < 12 ? "morning" : h < 17 ? "afternoon" : h < 21 ? "evening" : "night";
}
function timeContext() {
  const now = new Date();
  const dateStr = now.toLocaleDateString([], { weekday: "long", year: "numeric", month: "long", day: "numeric" });
  const timeStr = now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return `Today is ${dateStr}. Local time: ${timeStr} — ${timeOfDay()}.`;
}

// Vision/system context is injected as a normal user turn. deferResponse is
// left off deliberately: these messages exist precisely so the robot speaks
// first (proactively greeting whoever just walked into frame).
function sendContext(text) {
  if (brainName === "nvidia" && state.powerOn) {
    nvHistory.push({ role: "user", content: text });
    if (!nvThinking) nvTurn(sessionGen);
    return;
  }
  try {
    session?.sendText?.(text);
  } catch (e) {
    console.warn("sendContext failed:", e);
  }
}

async function handlePersonChange(who) {
  state.visitor = who;
  if (who === null) return;

  if (!state.powerOn) {
    logAction("👤 face detected — waking up to converse...");
    await powerOn();
  }
  if (!state.powerOn) return;

  if (!GREET_ON_SIGHT) {
    logAction(who === "unknown"
      ? "unfamiliar face in view (greeting suppressed)"
      : `recognized ${who} (greeting suppressed)`);
    if (who !== "unknown") peopleStore.touch(who);
    return;
  }
  if (who === "unknown") {
    logAction("👤 unfamiliar face in view");
    sendContext(
      `(Vision system: a new person has arrived in front of your camera. ${timeContext()} ` +
      "Greet them warmly: 'Hi! What's your name?', set expression to happy, perform wave_hello, " +
      "and wait for them to introduce themselves. Do not call remember_person yet.)",
      true
    );
    return;
  }

  logAction(`👤 recognized ${who}`);
  peopleStore.touch(who);
  const now = Date.now();
  if (now - (lastGreeted.get(who) || 0) < REGREET_COOLDOWN_MS) return;
  lastGreeted.set(who, now);

  const person = (await peopleStore.loadAll()).find((p) => p.name === who);
  const notes = person?.notes?.length
    ? ` What you remember about them: ${person.notes.join("; ")}.`
    : "";
  // The robot speaks FIRST (proactive greeting by name)
  sendContext(
    `(Vision system: ${who} just came into view of your camera. ${timeContext()}${notes} ` +
    `Greet them warmly and enthusiastically by name: 'Hi ${who}!', set expression to happy, ` +
    "perform wave_hello or nod_yes, and converse with them.)",
    true
  );
}

async function executePeopleTool(name, args) {
  try {
    if (name === "remember_person") {
      const personName = String(args.name || "").trim();
      if (!personName) return { status: "error", reason: "no name given" };
      const desc = faceEngine.captureDescriptor();
      if (!desc) {
        return { status: "error", reason: "no face clearly visible right now — ask them to face the camera" };
      }
      await peopleStore.savePerson(personName, desc);
      await faceEngine.refreshMatcher();
      lastGreeted.set(personName, Date.now()); // just met — skip the proactive re-greet
      logAction(`🧠 remembered person: ${personName}`);
      return { status: "success", remembered: personName };
    }

    if (name === "remember_fact") {
      const fact = String(args.fact || "").trim();
      const who = faceEngine.current && faceEngine.current !== "unknown" ? faceEngine.current : null;
      if (!who) return { status: "error", reason: "no recognized person in view to attach this memory to" };
      if (!fact) return { status: "error", reason: "empty fact" };
      await peopleStore.addNote(who, fact);
      logAction(`🧠 noted about ${who}: ${fact}`);
      return { status: "success", person: who, noted: fact };
    }

    if (name === "forget_person") {
      const personName = String(args.name || "").trim();
      const removed = await peopleStore.removeByName(personName);
      await faceEngine.refreshMatcher();
      lastGreeted.delete(personName);
      logAction(removed ? `🗑 forgot ${personName}` : `forget_person: "${personName}" not found`);
      return removed
        ? { status: "success", forgot: personName }
        : { status: "error", reason: `no one named "${personName}" in memory` };
    }

    return { status: "error", reason: `unknown people tool "${name}"` };
  } catch (e) {
    return { status: "error", reason: String(e?.message || e) };
  }
}
const PEOPLE_TOOLS = new Set(["remember_person", "remember_fact", "forget_person"]);

// ----------------------------------------------------------
// Body tools — the full humanoid in simulation.html.
//
// This process owns the conversation but not the 3D robot, so a motion is
// published on the relay and the simulator animates it. Walking and turning
// are also fed into the world model here, which keeps the dashboard's map and
// heading readout honest instead of showing a robot frozen at the origin.
// ----------------------------------------------------------
const BODY_TOOLS = new Set(["perform_motion", "stop_motion"]);

// Locomotion motions that should also move the world-model pose. Values are
// [metres per second forward, degrees per second of yaw].
const LOCOMOTION = {
  walk_forward: [0.85, 0], walk_backward: [-0.45, 0], run: [2.1, 0],
  turn_left: [0, 41], turn_right: [0, -41], spin: [0, 120],
  side_step_left: [0, 0], side_step_right: [0, 0],
};

let motionDriveTimer = null;

function motionLabel(id) {
  const m = MOTION_BY_ID[id];
  return m ? `${m.emoji} ${m.label}` : `🤖 ${id}`;
}

/** Keep the world model advancing while a looping locomotion motion runs. */
function driveWorldModel(motionId) {
  clearInterval(motionDriveTimer);
  motionDriveTimer = null;
  const drive = LOCOMOTION[motionId];
  if (!drive) return;
  const [mps, degPerSec] = drive;
  if (!mps && !degPerSec) return;
  const stepMs = 250;
  motionDriveTimer = setInterval(() => {
    if (!state.powerOn || state.motion !== motionId) {
      clearInterval(motionDriveTimer);
      motionDriveTimer = null;
      return;
    }
    // quiet: this runs 4x a second for as long as the robot walks, and logging
    // each step made the activity feed unreadable during any locomotion.
    if (degPerSec) {
      robot.execute("turn_robot", { angle_degrees: -degPerSec * (stepMs / 1000) }, { quiet: true });
    }
    if (mps) {
      robot.execute("move_robot", {
        direction: mps > 0 ? "forward" : "backward",
        distance_cm: Math.abs(mps) * (stepMs / 1000) * 100,
      }, { quiet: true });
    }
  }, stepMs);
}

function executeBodyTool(name, args) {
  // Power off means the whole robot is off. Without this gate a dashboard motion
  // tile (or a late tool call) could start the body moving seconds AFTER
  // shutdown, leaving a "powered off" robot doing push-ups.
  if (!state.powerOn && name !== "stop_motion") {
    logAction(`ignored ${args?.motion || name} — robot is powered off`);
    return { status: "error", reason: "robot is powered off; power on first" };
  }

  if (name === "stop_motion") {
    state.motion = "stand";
    driveWorldModel(null);
    relay.publish("motion", { motion: "stand" });
    logAction("body → stop, back to idle stand");
    hudShowGesture("⏹ Motion stopped", null);
    postLog("action", { type: "motion", message: "stop_motion" });
    return { status: "success", motion: "stand" };
  }

  if (name === "perform_motion") {
    const id = normalizeMotion(args?.motion);
    if (!id) {
      return { status: "error", reason: `unknown motion "${args?.motion}"`, hint: "call stop_motion or pick a listed motion" };
    }
    const def = MOTION_BY_ID[id];
    state.motion = id;
    relay.publish("motion", { motion: id });
    driveWorldModel(def.loop ? id : null);
    logAction(`body → ${id}${def.loop ? " (looping)" : ""}`);
    hudShowGesture(motionLabel(id), "running");
    postLog("action", { type: "motion", message: `${id} (${def.loop ? "loop" : `${def.duration}ms`})` });
    return {
      status: "success",
      motion: id,
      looping: !!def.loop,
      note: def.loop ? "running until stop_motion or another motion" : `runs for ~${def.duration}ms`,
    };
  }

  return { status: "error", reason: `unknown body tool ${name}` };
}

// ----------------------------------------------------------
// UI tools — drive the on-screen LED face (no robot/people side effects)
// ----------------------------------------------------------
const UI_TOOLS = new Set(["set_expression"]);
const EXPRESSIONS = new Set(EXPRESSION_LIST);

function executeUiTool(name, args) {
  if (name === "set_expression") return setExpression(args.emotion);
  return { status: "error", reason: `unknown ui tool ${name}` };
}

// The face screen is the robot's only display, so the motion that a voice
// command triggered has to be visible there — otherwise a tool call that fires
// correctly is indistinguishable from one that silently didn't.
let hudGestureTimer = null;

function hudShowGesture(label, kind = "running") {
  const el = els.hudGesture;
  if (!el) return;
  clearTimeout(hudGestureTimer);
  el.textContent = label;
  el.classList.remove("running", "error");
  if (kind) el.classList.add(kind);
  el.classList.add("show");

  // No completion signal comes back from the simulator, so the badge is held
  // a little past the longest motion rather than cleared on an event.
  hudGestureTimer = setTimeout(() => {
    el.classList.remove("show", "running", "error");
  }, kind === "error" ? 4000 : 9000);
}

function setExpression(emotion) {
  const e = String(emotion || "").toLowerCase();
  if (!EXPRESSIONS.has(e)) {
    return { status: "error", reason: `unknown emotion "${emotion}"` };
  }
  // An explicit tool call outranks inference, and keeps outranking it briefly —
  // otherwise the next spoken line's auto-detected mood would immediately
  // overwrite the emotion the model deliberately chose.
  explicitExpressionUntil = performance.now() + EXPLICIT_HOLD_MS;
  applyExpression(e, "tool");
  return { status: "success", expression: e };
}

// ----------------------------------------------------------
// Automatic expression — the face reacts to what it says.
//
// Nobody should have to tell a robot "make a happy expression". Every reply is
// scored by sentiment.js and the face follows on its own; set_expression is now
// an override rather than the only way the face ever moves.
// ----------------------------------------------------------
const EXPLICIT_HOLD_MS = 7000;
let explicitExpressionUntil = 0;

function applyExpression(e, source) {
  if (state.expression === e) return;
  state.expression = e;
  logAction(`expression → ${e}${source === "auto" ? " (auto)" : ""}`);
  // The simulator's head runs the same face, so it needs the same emotion.
  relay.publish("expression", { emotion: e });
}

/** Set the face from a line of the robot's own speech. */
function autoExpressFromSpeech(text) {
  if (performance.now() < explicitExpressionUntil) return;
  const e = inferExpression(text);
  if (e && EXPRESSIONS.has(e)) applyExpression(e, "auto");
}

/** React while the user is still talking, so the face isn't frozen mid-turn. */
function autoExpressFromUser(text) {
  if (performance.now() < explicitExpressionUntil) return;
  const e = inferListeningExpression(text);
  if (e && EXPRESSIONS.has(e)) applyExpression(e, "auto");
}

// The simulator can't see this window's audio, so speaking state is published.
// Throttled to state changes plus a slow level tick — an unthrottled per-frame
// publish would flood the relay socket with hundreds of messages a second.
let lastSpeakingPublish = 0;
function publishSpeaking(force = false) {
  const now = performance.now();
  if (!force && now - lastSpeakingPublish < 120) return;
  lastSpeakingPublish = now;
  relay.publish("speaking", { speaking: state.speaking, level: currentVolume });
}

// ----------------------------------------------------------
// Camera — supports two modes:
//   1. Browser webcam via getUserMedia (default)
//   2. ESP32-CAM MJPEG stream via /api/camera/stream proxy
//
// The mode is determined at boot by checking /api/mode for
// esp32_cam_configured. Face recognition works with both:
// webcam uses the <video> element directly, ESP32-CAM uses
// periodic /api/camera/snapshot frames drawn to a hidden canvas.
// ----------------------------------------------------------

/** Start camera using browser webcam (getUserMedia). */
async function startCameraWebcam() {
  try {
    camStream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
    });
    els.cameraFeed.srcObject = camStream;
    els.cameraIdle.style.display = "none";
    return true;
  } catch (e) {
    els.cameraIdle.textContent = "camera unavailable";
    logAction(`camera off — ${e.name || e}`);
    return false;
  }
}

let esp32CamDirectUrl = "";

/** Start camera using ESP32-CAM MJPEG stream via direct URL or backend proxy. */
async function startCameraEsp32() {
  try {
    // Create or reuse the <img> element for the MJPEG stream
    let img = document.getElementById("esp32CamFeed");
    if (!img) {
      img = document.createElement("img");
      img.id = "esp32CamFeed";
      img.style.cssText = "width:100%;height:100%;object-fit:cover;position:absolute;top:0;left:0;z-index:2;";
      // Insert before the idle placeholder
      const container = els.cameraFeed.parentElement;
      container.insertBefore(img, els.cameraIdle);
    }
    // Hide the <video> element, show the <img>
    els.cameraFeed.style.display = "none";
    img.style.display = "block";
    img.src = esp32CamDirectUrl || `/api/camera/stream`;
    img.onerror = () => {
      if (!img.src.includes('/api/camera/stream')) {
        img.src = `/api/camera/stream`;
      }
    };
    els.cameraIdle.style.display = "none";

    esp32CamMode = true;
    return true;
  } catch (e) {
    els.cameraIdle.textContent = "ESP32-CAM unavailable";
    logAction(`ESP32-CAM off — ${e.name || e}`);
    return false;
  }
}

async function startCamera() {
  if (esp32CamMode) return startCameraEsp32();
  return startCameraWebcam();
}

function stopCamera() {
  // Stop browser webcam tracks
  try { camStream?.getTracks().forEach((t) => t.stop()); } catch {}
  camStream = null;
  els.cameraFeed.srcObject = null;

  // Stop ESP32-CAM stream
  const espImg = document.getElementById("esp32CamFeed");
  if (espImg) {
    espImg.src = "";
    espImg.style.display = "none";
  }
  els.cameraFeed.style.display = "";

  els.cameraIdle.style.display = "";
  els.cameraIdle.textContent = "camera offline";
}

// A hidden canvas used to snapshot ESP32-CAM frames for face recognition.
let _esp32SnapshotCanvas = null;
let _esp32SnapshotInterval = null;

/** Create a face-recognition-compatible element from ESP32-CAM snapshots. */
function startEsp32FaceDetection() {
  if (!_esp32SnapshotCanvas) {
    _esp32SnapshotCanvas = document.createElement("canvas");
    _esp32SnapshotCanvas.width = 640;
    _esp32SnapshotCanvas.height = 480;
  }

  // Periodically fetch a snapshot and draw to canvas for face-api.js
  const fetchFrame = async () => {
    try {
      const resp = await fetch(`/api/camera/snapshot?t=${Date.now()}`);
      if (!resp.ok) return;
      const blob = await resp.blob();
      const bitmap = await createImageBitmap(blob);
      const ctx = _esp32SnapshotCanvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0, 640, 480);
      bitmap.close();
    } catch (e) {
      // Snapshot failed — ESP32-CAM may be temporarily unreachable
    }
  };

  // Fetch a frame every 500ms (2 fps for face recognition)
  _esp32SnapshotInterval = setInterval(fetchFrame, 500);
  fetchFrame(); // first frame immediately

  return _esp32SnapshotCanvas;
}

function stopEsp32FaceDetection() {
  if (_esp32SnapshotInterval) {
    clearInterval(_esp32SnapshotInterval);
    _esp32SnapshotInterval = null;
  }
}

// Boot the camera + face detection at page load — no API key needed.
// Checks the server to see if ESP32-CAM is configured.
async function bootCamera() {
  // Check if ESP32-CAM is configured on the server
  try {
    const modeRes = await fetch("/api/mode");
    if (modeRes.ok) {
      const modeData = await modeRes.json();
      if (modeData.esp32_cam_configured) {
        esp32CamMode = true;
        esp32CamDirectUrl = modeData.esp32_cam_url || "";
        logAction("ESP32-CAM detected — using hardware camera");
      }
    }
  } catch (e) {
    // Server unreachable — fall back to webcam
  }

  const ok = await startCamera();
  setMedia(ok, ok ? (esp32CamMode ? "ESP32-CAM ready" : "Camera ready") : "No camera");
  if (!ok) return;
  logAction(esp32CamMode ? "ESP32-CAM live — face detection starting…" : "camera live — face detection starting…");

  const faceOk = await faceEngine.init();
  if (faceOk) {
    if (esp32CamMode) {
      // Use snapshot canvas for face recognition with ESP32-CAM
      const canvas = startEsp32FaceDetection();
      faceEngine.start(canvas);
    } else {
      faceEngine.start(els.cameraFeed);
    }
    logAction("face engine ready — watching for faces");
    if (!state.powerOn) powerOn();
  }
}

// ----------------------------------------------------------
// Quota guards for the Ultravox brain.
//
// A realtime call bills for as long as it is open, so the two expensive
// mistakes are (a) two tabs each holding their own call and (b) a call left
// running with nobody talking. The backend caps duration and hangs up on
// silence; this side stops the duplicate-call case, which the backend cannot
// see, and tidies up locally.
// ----------------------------------------------------------
const BRAIN_LOCK_KEY = "robot_brain_owner";
const CLIENT_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const LOCK_STALE_MS = 6000;
let brainLockTimer = null;

/** Who currently owns the brain, or null. A holder that stopped heart-beating
 *  is treated as gone — otherwise a crashed tab would lock everyone out. */
function brainLockHolder() {
  try {
    const raw = localStorage.getItem(BRAIN_LOCK_KEY);
    if (!raw) return null;
    const { id, ts } = JSON.parse(raw);
    return Date.now() - ts > LOCK_STALE_MS ? null : id;
  } catch (e) {
    return null;
  }
}

function claimBrainLock() {
  const write = () => {
    try {
      localStorage.setItem(BRAIN_LOCK_KEY, JSON.stringify({ id: CLIENT_ID, ts: Date.now() }));
    } catch (e) { /* private mode — degrade to no lock */ }
  };
  write();
  clearInterval(brainLockTimer);
  brainLockTimer = setInterval(write, 2000);
}

function releaseBrainLock() {
  clearInterval(brainLockTimer);
  brainLockTimer = null;
  try {
    if (brainLockHolder() === CLIENT_ID) localStorage.removeItem(BRAIN_LOCK_KEY);
  } catch (e) { /* nothing to release */ }
}

// A closing tab must drop its call, or the plan keeps paying for it until the
// server-side ceiling expires.
window.addEventListener("pagehide", () => {
  if (state.powerOn) { try { powerOff(); } catch (e) {} }
  releaseBrainLock();
});

// Local idle watchdog. Ultravox hangs up on silence by itself; this is the
// belt-and-braces copy so our own state doesn't sit "online" afterwards.
const IDLE_POWEROFF_MS = 180_000;
let lastActivity = Date.now();
function markActivity() { lastActivity = Date.now(); }
setInterval(() => {
  if (!state.powerOn || brainName !== "ultravox") return;
  if (Date.now() - lastActivity < IDLE_POWEROFF_MS) return;
  logAction(`idle ${Math.round(IDLE_POWEROFF_MS / 1000)}s — powering down to save call time`);
  powerOff();
}, 15_000);

async function powerOn() {
  if (session || state.powerOn) return;

  // Refuse to start a second brain. Two windows on this origin would otherwise
  // each mint their own Ultravox call and bill twice for one robot.
  const holder = brainLockHolder();
  if (holder && holder !== CLIENT_ID) {
    logAction("another window already owns the brain — not starting a second call");
    setStatus("error", "brain already running in another window");
    transcriptSet("bot", "(Another tab is already running the robot. Use that one, or power it off there first — two live calls would bill twice.)");
    botLine = null;
    return;
  }
  claimBrainLock();
  markActivity();

  // Refresh matcher from local IndexedDB memory (persist learned faces across sessions)
  await faceEngine.refreshMatcher();

  // Reuse an existing sessionId if present, so a page refresh keeps appending
  // to the same conversation log instead of starting a new file.
  let sessionId = sessionStorage.getItem("robot_session_id");
  if (!sessionId) {
    const pad = (n) => String(n).padStart(2, "0");
    const d = new Date();
    sessionId = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    sessionStorage.setItem("robot_session_id", sessionId);
  }
  currentSessionId = sessionId;
  lastTaskStatuses.clear();

  retries = 0;
  await connect();
}

// Which brain the server says we may use. Fetched once at boot so a missing
// Ultravox key skips straight to nvidia instead of burning a failed call.
let serverMode = { mode: "auto", ultravox_configured: true, nvidia_configured: true };
let forcedBrain = null;   // dashboard override: "ultravox" | "nvidia" | null

async function loadServerMode() {
  try {
    const res = await fetch("/api/mode");
    if (res.ok) serverMode = await res.json();
    logAction(`brain policy: ${serverMode.mode}`
      + (serverMode.ultravox_configured ? "" : " (no ultravox key)")
      + (serverMode.nvidia_configured ? "" : " (no nvidia key)"));
  } catch (e) {
    console.warn("could not read /api/mode:", e);
  }
}

async function connect() {
  const gen = ++sessionGen;
  setStatus("connecting", "waking up…");

  const want = forcedBrain || serverMode.mode || "auto";
  const canUltravox = serverMode.ultravox_configured !== false;
  const canNvidia = serverMode.nvidia_configured !== false;

  if (want === "nvidia") {
    if (!canNvidia) return brainUnavailable("NVIDIA_API_KEY is not configured");
    return runNvidiaMode(gen);
  }

  if (!canUltravox) {
    if (!canNvidia) return brainUnavailable("no brain configured — set ULTRAVOX_API_KEY or NVIDIA_API_KEY in .env");
    return runNvidiaMode(gen, "no Ultravox key");
  }

  // "auto" falls back to nvidia if the Ultravox call can't be created (an
  // exhausted subscription is the usual cause); "ultravox" reports and stops.
  await runUltravoxMode(gen, want === "auto" && canNvidia);
}

function brainUnavailable(reason) {
  setStatus("error", reason);
  logAction(reason);
  transcriptSet("bot", `(${reason})`);
  botLine = null;
}

function maybeReconnect(reason) {
  if (!state.powerOn) return;

  // Every Ultravox reconnect mints a NEW billable call, so the generous retry
  // budget that suits a plain websocket is the wrong shape here.
  const budget = brainName === "ultravox" ? 2 : MAX_RETRIES;

  retries += 1;
  if (retries > budget) {
    teardownMedia();
    releaseBrainLock();
    setStatus("error", `link lost: ${reason}`);
    logAction(`brain gave up after ${budget} ${budget === 1 ? "retry" : "retries"}: ${reason}`);
    return;
  }
  setStatus("connecting", `reconnecting (${retries}/${budget})…`);
  logAction(`brain link dropped (${reason}); reconnecting in ${RETRY_DELAY_MS / 1000}s`);
  teardownMedia();
  const gen = sessionGen;
  setTimeout(() => { if (gen === sessionGen && state.powerOn) connect(); }, RETRY_DELAY_MS);
}

function teardownMedia() {
  state.speaking = false;
  els.speakingDot?.classList.remove("active");
  currentVolume = 0;
  publishSpeaking(true);
  teardownNvidia();

  if (lipSyncTimer) {
    clearInterval(lipSyncTimer);
    lipSyncTimer = null;
  }
  if (player) {
    // SpeakerPlayer owns its AudioContext; closing it releases the analyser
    // graph, which otherwise leaks a context per reconnect until Chrome caps us.
    try { player._ctx?.close(); } catch (e) {}
    player = null;
  }
}

/**
 * Silence every possible audio source, now and for the next couple of seconds.
 *
 * Power Off used to leave the robot talking, and there are three separate
 * reasons why, all of which need handling together:
 *   1. joinCall() may still be in flight — the call then CONNECTS after power
 *      off and starts playing, so leaving must target the session object we
 *      kept a handle on, not just the current `session`.
 *   2. Ultravox injects its own <audio> element; if leaveCall throws or races,
 *      that element keeps playing the downlink.
 *   3. Chrome's speechSynthesis (the NVIDIA brain) can resume a queued
 *      utterance after a single cancel().
 * Hence: kill it repeatedly on a short schedule instead of once.
 */
function silenceEverything() {
  // Web Speech: stop listening AND stop talking. Chrome can resume a queued
  // utterance after a single cancel(), which is why this runs on a schedule.
  nvActive = false;
  if (nvRec) {
    try { nvRec.onend = null; nvRec.onresult = null; nvRec.onerror = null; } catch (e) {}
    try { nvRec.abort(); } catch (e) {}
    nvRec = null;
  }
  try { window.speechSynthesis.cancel(); } catch (e) {}

  for (const s of [session, lastUvSession]) {
    if (!s) continue;
    try { s.leaveCall?.(); } catch (e) {}
  }

  for (const el of document.querySelectorAll("audio")) {
    try {
      el.pause();
      el.muted = true;
      el.srcObject?.getTracks?.().forEach((t) => t.stop());
      el.srcObject = null;
      el._lipSyncHooked = false;
    } catch (e) { /* element already gone */ }
  }
}

function powerOff() {
  sessionGen++; // invalidate all in-flight callbacks
  // Clear this BEFORE any teardown: every restart guard reads it, and leaving
  // it true during shutdown is what let the mic and the voice come back.
  state.powerOn = false;

  teardownNvidia();
  silenceEverything();
  session = null;
  window.activeUltravoxSession = null;
  brainName = "none";
  relay.publish("brain", { brain: "none" });

  // Catch a call that was still connecting when Power Off landed: its <audio>
  // element does not exist yet, so one sweep cannot possibly find it.
  const gen = sessionGen;
  for (const delay of [250, 800, 2000]) {
    setTimeout(() => { if (gen === sessionGen) silenceEverything(); }, delay);
  }

  clearInterval(motionDriveTimer);
  motionDriveTimer = null;
  state.motion = "stand";
  relay.publish("motion", { motion: "stand" });

  teardownMedia();
  releaseBrainLock();

  // Clear the session id on a deliberate power-off so the next boot starts a
  // fresh log; a refresh (which does not call this) keeps appending.
  sessionStorage.removeItem("robot_session_id");
  currentSessionId = null;

  setStatus("offline", "");
  setMedia(false, "Media off");
  logAction("cognitive core shut down");
}

// ----------------------------------------------------------
// Controls
// ----------------------------------------------------------
els.powerBtn.addEventListener("click", () => {
  if (state.powerOn) {
    powerOff();
  } else {
    powerOn();
  }
});
const exprBtns = document.querySelectorAll("#expressionControls .btn");
if (exprBtns) {
  exprBtns.forEach(btn => {
    btn.addEventListener("click", (e) => {
      setExpression(e.target.dataset.expr);
    });
  });
}
els.muteBtn.addEventListener("click", () => {
  state.muted = !state.muted;
  // Each brain holds the mic differently: Ultravox owns the track over WebRTC
  // (no local MediaStream to stop), while the NVIDIA brain owns a
  // SpeechRecognition instance that has to be started and stopped.
  try {
    if (brainName === "ultravox") {
      if (state.muted) session?.muteMic?.();
      else session?.unmuteMic?.();
    } else if (brainName === "nvidia") {
      if (state.muted) { try { nvRec?.abort(); } catch (e) {} }
      else if (!nvThinking) startNvRecognition(sessionGen);
    }
  } catch (e) {
    console.warn("mic toggle failed:", e);
  }
  els.muteBtn.textContent = state.muted ? "Unmute" : "Mute";
  els.muteBtn.classList.toggle("active", state.muted);
  logAction(`mic ${state.muted ? "muted" : "live"}`);
});

function sendText() {
  const text = els.textInput.value.trim();
  if (!text) return;
  els.textInput.value = "";
  transcriptDelta("user", text);
  postLog("conversation", { role: "user", text });
  userLine = null;
  if (brainName === "nvidia" && state.powerOn) {
    nvHistory.push({ role: "user", content: text });
    if (!nvThinking) nvTurn(sessionGen);
  } else if (session) {
    try { session.sendText(text); } catch (e) {
      transcriptDelta("robot", `(couldn't send that — ${e?.message || e})`);
      botLine = null;
    }
  } else {
    transcriptDelta("robot", "(power me on first — the brain is offline)");
    botLine = null;
  }
}
els.textSend.addEventListener("click", sendText);
els.textInput.addEventListener("keydown", (e) => { if (e.key === "Enter") sendText(); });

// ----------------------------------------------------------
// Task queue / HUD
// ----------------------------------------------------------
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const signed = (n) => { const s = Number(n).toFixed(2); return n >= 0 ? `+${s}` : s; };
const arrowFor = (deg) => ["→", "↗", "↑", "↖", "←", "↙", "↓", "↘"][Math.round(deg / 45) % 8];

function renderTasks() {
  const el = els.taskList;
  el.innerHTML = "";
  if (!state.tasks.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "No tasks yet. Ask the robot to do something.";
    el.appendChild(empty);
    return;
  }
  for (const t of state.tasks) {
    const row = document.createElement("div");
    row.className = `task task-${t.status} priority-${t.priority}`;
    const target = t.target ? ` · ${signed(t.target.x)}, ${signed(t.target.y)} m` : "";
    row.innerHTML = `
      <div class="task-head">
        <span class="task-type">${esc(t.type)}</span>
        <span class="task-status">${esc(t.status)}</span>
      </div>
      <div class="task-desc">${esc(t.description)}</div>
      <div class="task-meta">priority ${esc(t.priority)}${target}</div>`;
    el.appendChild(row);
  }
}

function renderHud() {
  const s = state.shown;
  els.coordWorld.textContent = `${signed(s.x)} , ${signed(s.y)}  m`;
  const deg = Math.round(((s.heading * 180) / Math.PI + 360) % 360);
  els.coordHeading.textContent = `${deg}° ${arrowFor(deg)}`;
  const lt = state.lookTarget;
  els.coordCam.textContent = lt
    ? `(${lt.cam.x.toFixed(2)}, ${lt.cam.y.toFixed(2)}) · z ${lt.cam.z.toFixed(2)} m` : "—";
  els.coordWorldTarget.textContent = lt
    ? `${signed(lt.world.x)} , ${signed(lt.world.y)}  m` : "—";
  els.statGripper.textContent = state.gripper.toUpperCase();
  els.statGripper.className = `metric-value ${state.gripper === "closed" ? "warn" : "ok"}`;
  els.statVisitor.textContent =
    state.visitor === null ? "—" : state.visitor === "unknown" ? "unknown" : state.visitor;
  els.statVisitor.className =
    `metric-value ${state.visitor === "unknown" ? "warn" : state.visitor ? "ok" : ""}`;
  const active = state.tasks.find((t) => t.status === "active");
  els.statCurrentTask.textContent = active ? `${active.type} · ${active.description}` : "idle";
}

// ----------------------------------------------------------
// World map + camera overlay render loop
// ----------------------------------------------------------
const ctx = els.simCanvas.getContext("2d");
const octx = els.cameraOverlay.getContext("2d");

function worldToCanvas(wx, wy) {
  const W = els.simCanvas.width, H = els.simCanvas.height;
  return {
    cx: ((wx + ROOM_HALF) / (2 * ROOM_HALF)) * W,
    cy: H - ((wy + ROOM_HALF) / (2 * ROOM_HALF)) * H,
  };
}

function tick() {
  const s = state.shown, t = state.target;
  s.x += (t.x - s.x) * 0.09;
  s.y += (t.y - s.y) * 0.09;
  let dh = t.heading - s.heading;
  while (dh > Math.PI) dh -= 2 * Math.PI;
  while (dh < -Math.PI) dh += 2 * Math.PI;
  s.heading += dh * 0.12;

  const last = state.trail[state.trail.length - 1];
  if (Math.hypot(t.x - last.x, t.y - last.y) > 0.05 && Math.hypot(s.x - last.x, s.y - last.y) > 0.02) {
    state.trail.push({ x: s.x, y: s.y });
    if (state.trail.length > 200) state.trail.shift();
  }
  if (state.lookTarget && performance.now() > state.lookTarget.shownUntil) state.lookTarget = null;

  drawWorld();
  drawOverlay();
  ledFace.render({
    expression: state.expression,
    speaking: state.speaking,
    awake: state.powerOn,
    listening: state.powerOn && !state.speaking && !state.muted,
    level: currentVolume,
  });
  renderHud();
  requestAnimationFrame(tick);
}

function drawWorld() {
  const W = els.simCanvas.width, H = els.simCanvas.height;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = "#fafaf7";
  ctx.fillRect(0, 0, W, H);

  // 0.5 m grid
  ctx.strokeStyle = "rgba(24,24,27,0.06)";
  ctx.lineWidth = 1;
  for (let m = -ROOM_HALF; m <= ROOM_HALF; m += 0.5) {
    const { cx } = worldToCanvas(m, 0);
    const { cy } = worldToCanvas(0, m);
    ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, H); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, cy); ctx.lineTo(W, cy); ctx.stroke();
  }

  // origin cross + meter labels
  const o = worldToCanvas(0, 0);
  ctx.strokeStyle = "rgba(24,24,27,0.18)";
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(o.cx - 8, o.cy); ctx.lineTo(o.cx + 8, o.cy); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(o.cx, o.cy - 8); ctx.lineTo(o.cx, o.cy + 8); ctx.stroke();
  ctx.fillStyle = "rgba(24,24,27,0.35)";
  ctx.font = "10px ui-monospace, Consolas, monospace";
  for (let m = -1; m <= 1; m++) {
    if (!m) continue;
    const { cx } = worldToCanvas(m, 0);
    const { cy } = worldToCanvas(0, m);
    ctx.fillText(`${m > 0 ? "+" : ""}${m}`, cx + 3, o.cy - 3);
    ctx.fillText(`${m > 0 ? "+" : ""}${m}`, o.cx + 3, cy - 3);
  }

  ctx.strokeStyle = "rgba(24,24,27,0.5)";
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, W - 2, H - 2);

  // trail
  if (state.trail.length > 1) {
    ctx.strokeStyle = "rgba(99,102,241,0.35)";
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    const p0 = worldToCanvas(state.trail[0].x, state.trail[0].y);
    ctx.moveTo(p0.cx, p0.cy);
    for (const p of state.trail) {
      const q = worldToCanvas(p.x, p.y);
      ctx.lineTo(q.cx, q.cy);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // active task target
  const activeTask = state.tasks.find((t) => t.status === "active" && t.target);
  if (activeTask) {
    const t = worldToCanvas(activeTask.target.x, activeTask.target.y);
    ctx.strokeStyle = "rgba(168,85,247,0.85)";
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.beginPath(); ctx.arc(t.cx, t.cy, 18, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "rgba(168,85,247,0.85)";
    ctx.font = "600 11px system-ui, sans-serif";
    ctx.fillText(`🎯 ${activeTask.type}`, t.cx + 22, t.cy + 4);
  }

  // look target
  if (state.lookTarget) {
    const l = worldToCanvas(state.lookTarget.world.x, state.lookTarget.world.y);
    ctx.strokeStyle = "rgba(234,179,8,0.9)";
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(l.cx, l.cy, 10, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(l.cx - 12, l.cy); ctx.lineTo(l.cx + 12, l.cy); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(l.cx, l.cy - 12); ctx.lineTo(l.cx, l.cy + 12); ctx.stroke();
  }

  // robot
  const s = state.shown;
  const p = worldToCanvas(s.x, s.y);
  const canvasHeading = -s.heading; // canvas y is flipped

  ctx.fillStyle = "rgba(99,102,241,0.14)";
  ctx.beginPath();
  ctx.moveTo(p.cx, p.cy);
  ctx.arc(p.cx, p.cy, 60, canvasHeading - CAMERA_HFOV / 2, canvasHeading + CAMERA_HFOV / 2);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = "#18181b";
  ctx.beginPath(); ctx.arc(p.cx, p.cy, 9, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.stroke();

  ctx.strokeStyle = "#6366f1"; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(p.cx, p.cy);
  ctx.lineTo(p.cx + Math.cos(canvasHeading) * 18, p.cy + Math.sin(canvasHeading) * 18);
  ctx.stroke();

  ctx.fillStyle = state.gripper === "closed" ? "#f59e0b" : "#10b981";
  ctx.beginPath();
  ctx.arc(p.cx + Math.cos(canvasHeading) * 18, p.cy + Math.sin(canvasHeading) * 18, 4, 0, Math.PI * 2);
  ctx.fill();
}

function drawOverlay() {
  // Size the overlay canvas to match the video element's actual display pixels
  // (DPR-aware), so the face box aligns perfectly with the video.
  const videoEl = els.cameraFeed;
  const rect = videoEl.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const cssW = Math.round(rect.width);
  const cssH = Math.round(rect.height);
  if (els.cameraOverlay.width !== cssW * dpr || els.cameraOverlay.height !== cssH * dpr) {
    els.cameraOverlay.width = cssW * dpr;
    els.cameraOverlay.height = cssH * dpr;
    octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  const W = cssW, H = cssH;
  octx.clearRect(0, 0, W, H);

  // face recognition box + name badge
  const fb = state.faceBox;
  if (fb) {
    const known = fb.label !== "unknown";
    const x = fb.x * W, y = fb.y * H, w = fb.w * W, h = fb.h * H;
    // Glowing box: cyan for known, amber for unknown
    octx.shadowColor = known ? "rgba(16,185,129,0.8)" : "rgba(245,158,11,0.8)";
    octx.shadowBlur = 10;
    octx.strokeStyle = known ? "rgba(16,185,129,0.95)" : "rgba(245,158,11,0.95)";
    octx.lineWidth = 2.5;
    octx.strokeRect(x, y, w, h);
    octx.shadowBlur = 0;
    // Corner accent marks
    const cs = Math.min(w, h) * 0.18;
    octx.strokeStyle = known ? "#10b981" : "#f59e0b";
    octx.lineWidth = 3;
    [[x,y],[x+w,y],[x,y+h],[x+w,y+h]].forEach(([cx,cy], i) => {
      const sx = i % 2 === 0 ? 1 : -1, sy = i < 2 ? 1 : -1;
      octx.beginPath();
      octx.moveTo(cx, cy + sy * cs); octx.lineTo(cx, cy); octx.lineTo(cx + sx * cs, cy);
      octx.stroke();
    });
    // Name badge
    const label = known ? fb.label : "unknown";
    octx.font = "600 13px system-ui, sans-serif";
    const tw = octx.measureText(label).width;
    const by = Math.max(22, y);
    octx.fillStyle = known ? "rgba(6,95,70,0.92)" : "rgba(120,53,15,0.92)";
    octx.beginPath();
    octx.roundRect(x, by - 22, tw + 16, 22, 4);
    octx.fill();
    octx.fillStyle = "#fff";
    octx.fillText(label, x + 8, by - 6);
  }

  const lt = state.lookTarget;
  if (!lt) return;
  const px = lt.cam.x * W, py = lt.cam.y * H;
  const pulse = 10 + 4 * Math.sin(performance.now() / 180);
  octx.strokeStyle = "rgba(234,179,8,0.95)";
  octx.lineWidth = 2.5;
  octx.beginPath(); octx.arc(px, py, pulse + 8, 0, Math.PI * 2); octx.stroke();
  octx.beginPath(); octx.moveTo(px - 20, py); octx.lineTo(px + 20, py); octx.stroke();
  octx.beginPath(); octx.moveTo(px, py - 20); octx.lineTo(px, py + 20); octx.stroke();
  octx.fillStyle = "rgba(15,23,42,0.9)";
  octx.fillRect(px + 22, py - 22, 130, 34);
  octx.fillStyle = "#fff";
  octx.font = "600 11px ui-monospace, Consolas, monospace";
  octx.fillText(`cam (${lt.cam.x.toFixed(2)}, ${lt.cam.y.toFixed(2)})`, px + 28, py - 8);
  octx.fillText(`z ${lt.cam.z.toFixed(2)} m`, px + 28, py + 6);
}

// ----------------------------------------------------------
// boot
// ----------------------------------------------------------
setStatus("offline", "");
setMedia(false, "Media off");
logAction(`display ready - click Power On to start`);
state.powerOn = false;
state.expression = "neutral";

requestAnimationFrame(tick);
// Auto-start camera + face detection without needing Power On.
bootCamera();
// Learn which brains are available before the first Power On, so a missing key
// is reported up front instead of as a failed call.
loadServerMode();

// Dashboard brain override — lets you force the NVIDIA brain without editing
// .env, which is what you want when Ultravox quota dies mid-demo.
relay.on("set_brain", (payload) => {
  const want = payload?.brain === "ultravox" || payload?.brain === "nvidia" ? payload.brain : null;
  forcedBrain = want;
  logAction(`brain override → ${want || "auto"}`);
  if (state.powerOn) {
    powerOff();
    setTimeout(powerOn, 600);
  }
});



// ----------------------------------------------------------
// Ultravox tool schema
//
// tools.js is written in the Gemini dialect (uppercase "OBJECT"/"STRING").
// Ultravox validates against strict JSON Schema, so the types are lowercased
// and the whole parameter object is handed over as one body parameter.
// ----------------------------------------------------------
function toJsonSchema(node) {
  if (Array.isArray(node)) return node.map(toJsonSchema);
  if (!node || typeof node !== "object") return node;
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "type" && typeof value === "string") {
      out.type = value.toLowerCase();
    } else if (key === "properties" && value && typeof value === "object") {
      out.properties = Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, toJsonSchema(v)])
      );
    } else if (key === "items") {
      out.items = toJsonSchema(value);
    } else {
      out[key] = value; // enum / description / required pass through unchanged
    }
  }
  return out;
}

function getUltravoxTools() {
  return buildTools()[0].functionDeclarations.map((t) => {
    const schema = toJsonSchema(t.parameters || { type: "object", properties: {} });
    const hasParams = schema.properties && Object.keys(schema.properties).length > 0;

    return {
      temporaryTool: {
        modelToolName: t.name,
        description: t.description,
        // A no-arg tool (stop_motion, stop_gesture) must not declare a required
        // parameter — an empty-object schema marked required is rejected, and
        // that takes every tool in the batch down with it.
        ...(hasParams ? {
          dynamicParameters: [
            { name: "args", location: "PARAMETER_LOCATION_BODY", schema, required: true },
          ],
        } : {}),
        client: {},
      },
    };
  });
}

// Guards against re-writing the same settled turn to the conversation log on
// every transcript revision.
let lastLoggedTranscript = "";

async function runUltravoxMode(gen, allowFallback = false) {
  brainName = "ultravox";
  // SpeakerPlayer is used purely for its AudioContext + AnalyserNode: Ultravox
  // plays the audio itself through its own <audio> element, and we tap that
  // stream to get a real speech level for lip-sync.
  player = new SpeakerPlayer({ onSpeaking: () => {} });
  await player.resume();

  const uvSession = new UltravoxSession();
  session = uvSession;
  lastUvSession = uvSession;
  window.activeUltravoxSession = uvSession;

  // ---- Tool dispatch: one handler per declared tool, four destinations ----
  const allTools = buildTools()[0].functionDeclarations;
  for (const t of allTools) {
    uvSession.registerToolImplementation(t.name, async (args) => {
      let parsedArgs = args;
      if (typeof parsedArgs === "string") {
        try { parsedArgs = JSON.parse(parsedArgs); } catch (e) { parsedArgs = {}; }
      }
      parsedArgs = parsedArgs || {};
      // getUltravoxTools() declares a single body parameter named "args", so
      // the model hands the real arguments back nested one level down.
      if (parsedArgs.args) parsedArgs = parsedArgs.args;

      let result;
      try {
        if (UI_TOOLS.has(t.name)) result = executeUiTool(t.name, parsedArgs);
        else if (BODY_TOOLS.has(t.name)) result = executeBodyTool(t.name, parsedArgs);
        else if (PEOPLE_TOOLS.has(t.name)) result = await executePeopleTool(t.name, parsedArgs);
        else result = robot.execute(t.name, parsedArgs);
      } catch (e) {
        // A throwing tool would stall the turn; report it as data instead.
        console.error(`tool ${t.name} threw:`, e);
        result = { status: "error", reason: String(e?.message || e) };
      }

      // Ultravox expects a string back from a client tool; handing it a raw
      // object loses the result and can stall the turn.
      return typeof result === "string" ? result : JSON.stringify(result ?? { status: "ok" });
    });
  }

  // ---- Connection status ----
  // The SDK's statuses are disconnected | disconnecting | connecting | idle |
  // listening | thinking | speaking. There is NO "connected" — the old check
  // for it never matched, so the robot sat on "Connecting…" for the whole call,
  // lip-sync was never hooked and the retry counter never reset.
  const LIVE_STATES = new Set(["idle", "listening", "thinking", "speaking"]);
  let uvLive = false;

  uvSession.addEventListener("status", () => {
    if (gen !== sessionGen) return;
    const s = uvSession.status;

    if (LIVE_STATES.has(s)) {
      if (!uvLive) {
        uvLive = true;
        retries = 0;
        logAction("online — listening (Ultravox realtime voice)");
        setMedia(true, camStream ? "Voice + camera" : "Voice only");
        relay.publish("brain", { brain: "ultravox" });
        hookLipSync(uvSession);
      }
      setStatus("online",
        s === "speaking" ? "Speaking" : s === "thinking" ? "Thinking" : "Ultravox Live");

      // Taking the speaking flag straight from the SDK is more reliable than
      // thresholding the analyser, and it drives the mouth on both faces.
      const speaking = s === "speaking";
      if (speaking !== state.speaking) {
        state.speaking = speaking;
        els.speakingDot?.classList.toggle("active", speaking);
        publishSpeaking(true);
      }
      // Any real turn counts as activity for the idle watchdog.
      if (s === "listening" || s === "thinking") markActivity();
    } else if (s === "disconnected") {
      uvLive = false;
      maybeReconnect("Ultravox session disconnected");
    }
  });

  // ---- Transcripts ----
  uvSession.addEventListener("transcripts", () => {
    if (gen !== sessionGen) return;
    const transcripts = uvSession.transcripts;
    if (!transcripts) return;

    // Rebuilt rather than appended: Ultravox revises the in-flight entry in
    // place as recognition firms up, so appending would duplicate text.
    els.transcript.innerHTML = "";
    let lastRole = null, lastText = "", lastUserText = "";

    for (const t of transcripts) {
      const role = t.speaker === "user" ? "user" : "bot";
      const div = document.createElement("div");
      div.className = `line ${role}`;
      const b = document.createElement("b");
      b.textContent = role === "user" ? "You: " : "Robot: ";
      div.appendChild(b);
      const span = document.createElement("span");
      span.textContent = t.text;
      div.appendChild(span);
      els.transcript.appendChild(div);

      lastRole = role;
      lastText = t.text;
      if (role === "user") lastUserText = t.text;
    }
    els.transcript.scrollTop = els.transcript.scrollHeight;

    if (lastUserText) markActivity();   // keeps the idle watchdog at bay

    if (lastRole) {
      relay.publish("transcript", { role: lastRole, text: lastText, isNew: false });
      // Drive the face off the words as they arrive, so the expression lands
      // with the sentence instead of trailing it.
      if (lastRole === "bot") autoExpressFromSpeech(lastText);
      else autoExpressFromUser(lastText);
      // Persist only settled turns; the in-flight one keeps being revised.
      const settled = transcripts.filter((t) => t.isFinal);
      const newest = settled[settled.length - 1];
      if (newest && newest.text !== lastLoggedTranscript) {
        lastLoggedTranscript = newest.text;
        postLog("conversation", {
          role: newest.speaker === "user" ? "user" : "robot",
          text: newest.text,
        });
      }
    }
  });

  logAction("connecting -> Ultravox (creating call)");

  try {
    // The API key never reaches the browser: our FastAPI backend mints the
    // call server-side and returns only the single-use joinUrl.
    const response = await fetch("/api/ultravox", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemPrompt: SYSTEM_PROMPT,
        model: ULTRAVOX_MODEL,
        voice: VOICE_NAME,
        selectedTools: getUltravoxTools(),
      }),
    });

    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      // 429 is our own quota guard, not Ultravox rejecting us. Falling back to
      // the other brain here would be wrong — the right answer is "wait".
      if (response.status === 429) {
        session = null;
        window.activeUltravoxSession = null;
        teardownMedia();
        releaseBrainLock();
        setStatus("offline", "");
        logAction(`quota guard: ${errData.error || "call minted too recently"}`);
        transcriptSet("bot", `(${errData.error || "A call was just created — wait a few seconds before powering on again."})`);
        botLine = null;
        return;
      }
      throw new Error(errData.error || response.statusText);
    }

    const callData = await response.json();
    if (!callData.joinUrl) throw new Error("backend returned no joinUrl");
    if (gen !== sessionGen) return;   // powered off while the call was minting

    await uvSession.joinCall(callData.joinUrl);

    // Power Off can land while joinCall is in flight. Without this the call
    // finishes connecting to a session nobody wants and starts talking.
    if (gen !== sessionGen) {
      try { uvSession.leaveCall?.(); } catch (e) {}
      silenceEverything();
      return;
    }
    if (state.muted) { try { uvSession.muteMic(); } catch (e) {} }
  } catch (e) {
    session = null;
    window.activeUltravoxSession = null;
    teardownMedia();
    const reason = String(e?.message || e);
    logAction(`Ultravox unavailable: ${reason}`);

    // An exhausted subscription is the common case ("Set up your subscription
    // to make more calls"), and it reads identically to a broken key. Rather
    // than leaving the robot mute, hand over to the NVIDIA brain — but SAY so,
    // both in the log and on screen, so nobody debugs the wrong pipeline.
    const quota = /subscription|quota|billing|limit|payment/i.test(reason);
    if (allowFallback && gen === sessionGen) {
      const why = quota ? "Ultravox out of quota" : "Ultravox unreachable";
      transcriptSet("bot", `(${why} — switching to the NVIDIA brain. Slightly slower, everything else works.)`);
      botLine = null;
      return runNvidiaMode(gen, why);
    }

    setStatus("error", reason);
    transcriptSet("bot", quota
      ? `(Ultravox says the subscription is out of calls. Set ROBOT_MODE=nvidia in .env to use the NVIDIA brain instead, or renew the plan.)`
      : `(voice brain unavailable — ${reason}. Check ULTRAVOX_API_KEY in .env, then power on again.)`);
    botLine = null;
  }
}

// Ultravox injects its own <audio> element for the WebRTC downlink. Tapping
// that stream (rather than the element) keeps the browser's echo cancellation
// intact — routing it through a MediaElementSource made the mic hear the robot
// and wrecked speaker identification.
let lipSyncTimer = null;
function hookLipSync(uvSession) {
  setTimeout(() => {
    if (session !== uvSession || !player?._ctx) return;
    for (const el of document.querySelectorAll("audio")) {
      if (!el.srcObject || el._lipSyncHooked) continue;
      if (!el.srcObject.getAudioTracks?.().length) continue;
      try {
        el._lipSyncHooked = true;
        const srcNode = player._ctx.createMediaStreamSource(el.srcObject);
        srcNode.connect(player._analyser);
        // Deliberately NOT connected to destination — the <audio> element is
        // still doing the playback, and doubling it would echo.
      } catch (err) {
        console.warn("Could not hook Ultravox audio for lip-sync:", err);
      }
    }

    clearInterval(lipSyncTimer);
    lipSyncTimer = setInterval(() => {
      if (session !== uvSession) {
        clearInterval(lipSyncTimer);
        lipSyncTimer = null;
        return;
      }
      const level = player?.getLevel?.() ?? 0;
      currentVolume = level;
      const speaking = level > 0.05;
      if (speaking !== state.speaking) {
        state.speaking = speaking;
        els.speakingDot?.classList.toggle("active", speaking);
        publishSpeaking(true);
      } else if (speaking) {
        publishSpeaking();      // keep the simulator's mouth moving in step
      }
    }, 60);
  }, 900);
}

// ============================================================
// NVIDIA voice brain — the fallback that needs no Ultravox quota.
//
// browser SpeechRecognition -> /api/chat (NVIDIA, with tool calling)
//   -> tools run through the SAME dispatch as Ultravox
//   -> browser speechSynthesis
//
// Turn-based rather than realtime, so it is slower and barge-in is coarser.
// It exists because Ultravox quota runs out mid-demo and a robot that can't
// talk at all is worse than one that talks with a beat of latency.
// ============================================================

/** tools.js is in the Gemini dialect; NVIDIA wants OpenAI function specs. */
function getNvidiaTools() {
  return buildTools()[0].functionDeclarations.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: toJsonSchema(t.parameters || { type: "object", properties: {} }),
    },
  }));
}

let nvHistory = [];
let nvRec = null;              // SpeechRecognition instance
let nvThinking = false;        // a turn is in flight — don't start another
// Hard kill switch, checked before anything (re)starts the mic. state.powerOn
// is NOT enough: powerOff() tears the brain down before setStatus("offline")
// flips that flag, so SpeechRecognition.onend cheerfully restarted the mic
// mid-shutdown and the robot kept listening after Power Off.
let nvActive = false;
let nvUtterance = null;

/** Run one tool call through the same dispatch Ultravox uses. */
async function dispatchTool(name, args) {
  try {
    if (UI_TOOLS.has(name)) return executeUiTool(name, args);
    if (BODY_TOOLS.has(name)) return executeBodyTool(name, args);
    if (PEOPLE_TOOLS.has(name)) return await executePeopleTool(name, args);
    return robot.execute(name, args);
  } catch (e) {
    console.error(`tool ${name} threw:`, e);
    return { status: "error", reason: String(e?.message || e) };
  }
}

// Chrome populates speechSynthesis.getVoices() ASYNCHRONOUSLY — it returns an
// empty array on first call and fires `voiceschanged` later. Reading it inline
// at speak time therefore found nothing, left utterance.voice null, and every
// reply came out in the flat default voice instead of a natural one. So: cache
// the list, refresh it on the event, and pick from the cache.
let voiceCache = [];
const PREFERRED_VOICES = [
  "Microsoft Aria Online (Natural)",
  "Microsoft Jenny Online (Natural)",
  "Microsoft Sonia Online (Natural)",
  "Microsoft Emma Online (Natural)",
  "Google US English",
  "Samantha",
];

function refreshVoices() {
  try {
    const v = window.speechSynthesis?.getVoices?.() || [];
    if (v.length) voiceCache = v;
  } catch (e) { /* unsupported browser */ }
}
refreshVoices();
if (window.speechSynthesis) {
  window.speechSynthesis.addEventListener?.("voiceschanged", refreshVoices);
}

function pickVoice() {
  if (!voiceCache.length) refreshVoices();
  return PREFERRED_VOICES.map((n) => voiceCache.find((v) => v.name.includes(n))).find(Boolean)
    || voiceCache.find((v) => v.lang === "en-US")
    || voiceCache.find((v) => v.lang?.startsWith("en"))
    || null;
}

/** Speak with the browser voice, driving the same mouth/lip-sync state. */
function nvSpeak(text) {
  return new Promise((resolve) => {
    const clean = String(text || "")
      .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "")  // emoji read aloud badly
      .replace(/[*_`#]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!clean) return resolve();

    const synth = window.speechSynthesis;
    synth.cancel();

    const u = new SpeechSynthesisUtterance(clean);
    nvUtterance = u;
    u.voice = pickVoice();
    u.rate = 1.05;
    u.pitch = 1.0;

    // No real audio analyser here, so the mouth is driven by a synthetic level
    // that starts and stops with the utterance.
    let flap = null;
    const start = () => {
      state.speaking = true;
      els.speakingDot?.classList.add("active");
      flap = setInterval(() => {
        currentVolume = 0.18 + Math.random() * 0.22;
        publishSpeaking();
      }, 80);
    };
    const done = () => {
      clearInterval(flap);
      currentVolume = 0;
      state.speaking = false;
      els.speakingDot?.classList.remove("active");
      publishSpeaking(true);
      nvUtterance = null;
      resolve();
    };

    u.onstart = start;
    u.onend = done;
    u.onerror = done;

    // Chrome sometimes swallows onstart/onend entirely; a duration-based
    // backstop keeps the mic from staying shut forever.
    const backstop = setTimeout(() => { if (nvUtterance === u) done(); },
      Math.max(6000, (clean.length / 11) * 1000 + 4000));
    const wrapped = () => { clearTimeout(backstop); };
    u.addEventListener("end", wrapped);
    u.addEventListener("error", wrapped);

    setTimeout(() => synth.speak(u), 60);
  });
}

/** One full turn: send history, run any tools, loop until the model speaks. */
async function nvTurn(gen) {
  nvThinking = true;
  try {
    // At most 3 tool rounds — enough for expression + motion + a follow-up.
    // On the last round tools are taken away (tool_choice: "none"), because
    // this model will happily keep calling tools forever and never say a word;
    // removing the option is what forces it to actually speak.
    const ROUNDS = 3;
    for (let round = 0; round < ROUNDS; round++) {
      if (gen !== sessionGen) return;
      const lastRound = round === ROUNDS - 1;

      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: nvHistory,
          tools: getNvidiaTools(),
          // Low temperature on purpose: this brain's job is to answer what was
          // said, not to be inventive. Higher settings had it wandering onto
          // topics the user never mentioned.
          temperature: 0.3,
          ...(lastRound ? { tool_choice: "none" } : {}),
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || res.statusText);
      }
      const data = await res.json();
      if (gen !== sessionGen) return;

      const calls = data.tool_calls || [];

      if (calls.length) {
        for (const c of calls) {
          const name = c.function?.name;
          let args = {};
          try { args = JSON.parse(c.function?.arguments || "{}"); } catch (e) { args = {}; }
          await dispatchTool(name, args);
        }

        // For prompt templates that only support single tool-calls at once (like Llama 3.1 8B):
        const primaryCall = calls[0];
        nvHistory.push({
          role: "assistant",
          content: data.text || "",
          tool_calls: [primaryCall],
        });
        nvHistory.push({
          role: "tool",
          tool_call_id: primaryCall.id,
          content: JSON.stringify({ status: "ok" }),
        });

        // If it also produced words, say them now rather than after the tools.
        if (data.text) {
          transcriptSet("bot", data.text);
          botLine = null;
          autoExpressFromSpeech(data.text);
          postLog("conversation", { role: "robot", text: data.text });
          await nvSpeak(data.text);
        }
        continue;   // go back for the spoken follow-up
      }

      const text = data.text || "";
      nvHistory.push({ role: "assistant", content: text });
      if (text) {
        transcriptSet("bot", text);
        botLine = null;
        autoExpressFromSpeech(text);
        postLog("conversation", { role: "robot", text });
        await nvSpeak(text);
      } else if (data.finish_reason === "length") {
        logAction("nvidia: reasoning filled the token budget, no reply");
      }
      break;
    }
  } catch (e) {
    const reason = String(e?.message || e);
    logAction(`nvidia turn failed — ${reason}`);
    transcriptSet("bot", `(brain error — ${reason})`);
    botLine = null;
  } finally {
    nvThinking = false;
    // Trim history but always keep the system prompt at index 0.
    if (nvHistory.length > 41) nvHistory = [nvHistory[0], ...nvHistory.slice(-40)];
    if (nvActive && gen === sessionGen && !state.muted) startNvRecognition(gen);
  }
}

function startNvRecognition(gen) {
  if (!nvActive || gen !== sessionGen) return;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    setStatus("error", "this browser has no SpeechRecognition");
    logAction("nvidia mode needs Chrome or Edge (SpeechRecognition missing)");
    return;
  }
  if (nvRec) { try { nvRec.abort(); } catch (e) {} nvRec = null; }

  const rec = new SR();
  nvRec = rec;
  rec.continuous = true;
  rec.interimResults = true;
  rec.lang = "en-US";

  let silence = null;
  let heard = "";

  rec.onresult = (ev) => {
    if (gen !== sessionGen || nvThinking) return;
    let text = "";
    for (let i = ev.resultIndex; i < ev.results.length; i++) text += ev.results[i][0].transcript;
    text = text.trim();
    if (text) {
      heard = text;
      transcriptSet("user", heard);
      autoExpressFromUser(heard);
    }

    // Fire on ~1.2 s of silence: long enough for a breath, short enough that
    // the reply doesn't feel abandoned.
    clearTimeout(silence);
    silence = setTimeout(() => {
      if (!heard || gen !== sessionGen || nvThinking) return;
      const utterance = heard;
      heard = "";
      userLine = null;
      postLog("conversation", { role: "user", text: utterance });
      nvHistory.push({ role: "user", content: utterance });
      try { rec.stop(); } catch (e) {}   // mic off while it talks — no self-hearing
      nvTurn(gen);
    }, 1200);
  };

  rec.onerror = (ev) => {
    if (ev.error === "no-speech" || ev.error === "aborted") return;

    // A denied or unavailable mic is permanent for this page load. Retrying it
    // produced an error every ~250 ms forever (onerror → onend → restart),
    // which buried the real log under hundreds of identical lines.
    if (ev.error === "not-allowed" || ev.error === "service-not-allowed") {
      nvActive = false;
      logAction("microphone blocked — allow mic access and power on again (typing still works)");
      // Deliberately stays ONLINE rather than erroring out: the brain is fine,
      // only the ears are missing, and typed input must keep working — which it
      // wouldn't if this cleared state.powerOn.
      setStatus("online", "typing only — mic blocked");
      return;
    }
    logAction(`mic error: ${ev.error}`);
  };

  rec.onend = () => {
    clearTimeout(silence);
    // Restart unless we're mid-turn (nvTurn restarts it when it finishes).
    if (nvActive && gen === sessionGen && !state.muted && !nvThinking) {
      setTimeout(() => {
        if (nvActive && gen === sessionGen && !nvThinking) { try { rec.start(); } catch (e) {} }
      }, 250);
    }
  };

  try { rec.start(); } catch (e) {}
}

async function runNvidiaMode(gen, reason = "") {
  brainName = "nvidia";
  nvActive = true;
  nvHistory = [{ role: "system", content: SYSTEM_PROMPT }];

  setStatus("online", "Chat Input + Voice Output");
  setMedia(true, camStream ? "ESP32-CAM + Voice Output" : "Voice Output");
  logAction("online — NVIDIA brain (Chat input + Voice output + ESP32 Vision)");
  relay.publish("brain", { brain: "nvidia" });

  // Warm the voice cache now so replies speak with a natural voice.
  refreshVoices();
  const v = pickVoice();
  logAction(v ? `voice: ${v.name}` : "voice: browser default (no named voices yet)");

  // Mic recognition disabled — converse via Chat Input + Voice Output
  // startNvRecognition(gen);
}

function teardownNvidia() {
  nvActive = false;          // must come first — onend checks it
  nvThinking = false;
  if (nvRec) {
    // Null the handlers before aborting: abort() fires onend synchronously, and
    // a live handler there is exactly how the mic used to resurrect itself.
    try { nvRec.onend = null; nvRec.onresult = null; nvRec.onerror = null; } catch (e) {}
    try { nvRec.abort(); } catch (e) {}
    try { nvRec.stop(); } catch (e) {}
    nvRec = null;
  }
  try { window.speechSynthesis.cancel(); } catch (e) {}
  nvUtterance = null;
  nvHistory = [];
}
