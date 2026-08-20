// ============================================================
// Control dashboard.
//
// A thin remote for the display device: it publishes intents on the relay and
// mirrors what comes back. It holds no brain, no session and no API key — the
// display device owns the conversation, which is why power/mute/text all
// round-trip rather than acting locally.
// ============================================================

import { relay } from './relay.js';
import { MOTIONS, MOTION_BY_ID, MOTION_CATEGORIES } from './motions.js';
import { EXPRESSIONS } from './face-renderer.js';

const $ = (id) => document.getElementById(id);

const els = {
    statusPill: $('statusPill'),
    statusText: $('statusText'),
    brainPill: $('brainPill'),
    brainText: $('brainText'),
    brainBtns: document.querySelectorAll('.brain-btn'),
    modeBtns: document.querySelectorAll('.mode-btn'),
    powerBtn: $('powerBtn'),
    muteBtn: $('muteBtn'),
    transcript: $('transcript'),
    actionLog: $('actionLog'),
    taskList: $('taskList'),
    logCount: $('logCount'),
    taskCount: $('taskCount'),
    textInput: $('textInput'),
    composer: $('composer'),
    clearConvoBtn: $('clearConvoBtn'),
    motionLibrary: $('motionLibrary'),
    motionSearch: $('motionSearch'),
    stopMotionBtn: $('stopMotionBtn'),
    nowMotion: $('nowMotion'),
    exprRow: $('exprRow'),
    camBtns: document.querySelectorAll('.cam-btn'),
    followBtn: $('followBtn'),
    gridBtn: $('gridBtn'),
    camToggleBtn: $('camToggleBtn'),
    recenterBtn: $('recenterBtn'),
    remoteVideo: $('remoteVideo'),
    esp32Cam: $('esp32Cam'),
    camFrame: document.querySelector('.cam-frame'),
    modeNote: $('modeNote'),
};

let isPowerOn = false;
let isMuted = false;

/** Replace a container's contents, dropping any .empty placeholder. */
function clearEmpty(el) {
    const ph = el.querySelector('.empty');
    if (ph) ph.remove();
}

/** Keep a scroll container pinned to the bottom only if it already was. */
function appendPinned(el, node, max = 400) {
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    clearEmpty(el);
    el.appendChild(node);
    while (el.children.length > max) el.removeChild(el.firstChild);
    if (atBottom) el.scrollTop = el.scrollHeight;
}

// ---------------- Face display mode ----------------
els.modeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
        els.modeBtns.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        relay.publish('display_mode', { mode: btn.dataset.mode });
    });
});

// ---------------- Motion library ----------------
// The complete catalogue lives here, because this is the single control surface:
// /robot and /sim are pure views with no buttons at all.
const motionTiles = new Map();
for (const cat of MOTION_CATEGORIES) {
    const inCat = MOTIONS.filter((m) => m.cat === cat.id);
    if (!inCat.length) continue;

    const label = document.createElement('div');
    label.className = 'cat-label';
    label.dataset.cat = cat.id;
    label.textContent = cat.label;
    els.motionLibrary.appendChild(label);

    const grid = document.createElement('div');
    grid.className = 'motion-grid';
    grid.dataset.cat = cat.id;
    for (const m of inCat) {
        const b = document.createElement('button');
        b.className = 'm-tile';
        b.type = 'button';
        b.dataset.motion = m.id;
        b.title = m.desc;
        b.innerHTML = '<span class="em"></span><span class="tx"></span>';
        b.querySelector('.em').textContent = m.emoji;
        b.querySelector('.tx').textContent = m.label;
        if (m.loop) {
            const l = document.createElement('span');
            l.className = 'loopmark';
            l.textContent = '∞';
            b.appendChild(l);
        }
        b.addEventListener('click', () => relay.publish('test_motion', { motion: m.id }));
        grid.appendChild(b);
        motionTiles.set(m.id, b);
    }
    els.motionLibrary.appendChild(grid);
}

els.motionSearch.addEventListener('input', (ev) => {
    const q = ev.target.value.trim().toLowerCase();
    for (const [id, btn] of motionTiles) {
        const m = MOTION_BY_ID[id];
        const hit = !q || id.includes(q) ||
            m.label.toLowerCase().includes(q) || m.desc.toLowerCase().includes(q);
        btn.style.display = hit ? '' : 'none';
    }
    // Hide a category heading once everything under it is filtered out.
    for (const cat of MOTION_CATEGORIES) {
        const grid = els.motionLibrary.querySelector(`.motion-grid[data-cat="${cat.id}"]`);
        const label = els.motionLibrary.querySelector(`.cat-label[data-cat="${cat.id}"]`);
        if (!grid || !label) continue;
        const any = [...grid.children].some((c) => c.style.display !== 'none');
        grid.style.display = any ? '' : 'none';
        label.style.display = any ? '' : 'none';
    }
});

els.stopMotionBtn.addEventListener('click', () => {
    relay.publish('test_motion', { motion: 'stand' });
});

relay.on('motion', (payload) => {
    if (!payload?.motion) return;
    const m = MOTION_BY_ID[payload.motion];
    els.nowMotion.textContent = m ? `${m.emoji} ${m.label}` : payload.motion;
    for (const [id, btn] of motionTiles) btn.classList.toggle('active', id === payload.motion);
});

// ---------------- Expression ----------------
// Normally automatic (see sentiment.js); these are a manual override that goes
// through the display device so both faces and the log stay in step.
const exprTiles = new Map();
for (const e of EXPRESSIONS) {
    const b = document.createElement('button');
    b.className = 'e-btn';
    b.type = 'button';
    b.textContent = e;
    b.addEventListener('click', () => relay.publish('set_expression', { emotion: e }));
    els.exprRow.appendChild(b);
    exprTiles.set(e, b);
}
relay.on('expression', (payload) => {
    if (!payload?.emotion) return;
    for (const [name, btn] of exprTiles) btn.classList.toggle('active', name === payload.emotion);
});

// ---------------- Simulation view ----------------
els.camBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
        els.camBtns.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        relay.publish('sim_view', { preset: btn.dataset.cam });
    });
});

let follow = true;
els.followBtn.addEventListener('click', () => {
    follow = !follow;
    els.followBtn.setAttribute('aria-pressed', String(follow));
    relay.publish('sim_follow', { on: follow });
});

let gridOn = true;
els.gridBtn.addEventListener('click', () => {
    gridOn = !gridOn;
    els.gridBtn.setAttribute('aria-pressed', String(gridOn));
    relay.publish('sim_grid', { on: gridOn });
});

els.recenterBtn.addEventListener('click', () => relay.publish('sim_recenter', {}));

let camOn = false;
els.camToggleBtn.addEventListener('click', () => {
    camOn = !camOn;
    els.camToggleBtn.setAttribute('aria-pressed', String(camOn));
    relay.publish('show_camera', { on: camOn });
});

// ---------------- Voice brain selection ----------------
// "auto" tries Ultravox and falls back to Web Speech when the subscription is
// out of calls. The explicit buttons exist because that failure happens
// mid-demo, and editing .env + restarting is not an option at that moment.
els.brainBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
        els.brainBtns.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const brain = btn.dataset.brain;
        relay.publish('set_brain', { brain: brain === 'auto' ? null : brain });
    });
});

const BRAIN_LABEL = {
    ultravox: 'Ultravox realtime',
    nvidia: 'Web Speech + NVIDIA',
    none: 'no brain',
};
relay.on('brain', (payload) => {
    const b = payload?.brain || 'none';
    els.brainText.textContent = BRAIN_LABEL[b] || b;
    els.brainPill.dataset.state =
        b === 'none' ? 'offline' : b === 'ultravox' ? 'online' : 'speaking';
});

// Show the server's policy before anything is powered on, so a missing key is
// visible up front rather than as a failed call.
(async () => {
    try {
        const res = await fetch('/api/mode');
        if (!res.ok) return;
        const m = await res.json();

        // Ultravox switched off server-side: drop the buttons that would select
        // it rather than leaving them to fail. A control that cannot work is
        // worse than no control -- especially mid-demo, which is when someone
        // reaches for the brain switch in the first place.
        if (m.ultravox_enabled === false) {
            [...els.brainBtns].forEach((b) => {
                if (b.dataset.brain !== 'nvidia') b.remove();
            });
            els.brainBtns = document.querySelectorAll('.brain-btn');
        }

        const notes = [];
        if (m.ultravox_enabled === false) notes.push('ultravox off');
        else if (!m.ultravox_configured) notes.push('no ultravox key');
        if (!m.nvidia_configured) notes.push('no nvidia key');
        els.modeNote.textContent =
            `brain policy ${m.mode}${notes.length ? ` · ${notes.join(' · ')}` : ''} · ${m.nvidia_model}`;
        const match = [...els.brainBtns].find((b) => b.dataset.brain === m.mode);
        if (match) {
            els.brainBtns.forEach((b) => b.classList.remove('active'));
            match.classList.add('active');
        }
    } catch (e) { /* dashboard still works without it */ }
})();

// ---------------- Power / mute / text ----------------
els.powerBtn.addEventListener('click', () => {
    isPowerOn = !isPowerOn;
    relay.publish('power', { on: isPowerOn });
});

els.muteBtn.addEventListener('click', () => {
    isMuted = !isMuted;
    els.muteBtn.textContent = isMuted ? 'Unmute mic' : 'Mute mic';
    els.muteBtn.classList.toggle('active', isMuted);
    relay.publish('mute', { muted: isMuted });
});

els.composer.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = els.textInput.value.trim();
    if (!text) return;
    relay.publish('text', { text });
    els.textInput.value = '';
});

els.clearConvoBtn.addEventListener('click', () => {
    els.transcript.innerHTML = '<div class="empty">Cleared.</div>';
    userTurn = null;
    botTurn = null;
    lastRole = null;
    lastText = null;
});

// ---------------- Status ----------------
relay.on('status', (payload) => {
    els.statusPill.dataset.state = payload.state;
    els.statusText.textContent =
        payload.state === 'online' ? 'Online' :
        payload.state === 'connecting' ? 'Connecting…' :
        payload.state === 'error' ? (payload.detail || 'Error') : 'Offline';

    isPowerOn = payload.state === 'online' || payload.state === 'connecting';
    els.powerBtn.textContent = isPowerOn ? 'Power off' : 'Power on';
    els.powerBtn.classList.toggle('danger', isPowerOn);
    els.powerBtn.classList.toggle('primary', !isPowerOn);
});

// ---------------- Conversation ----------------
let userTurn = null;
let botTurn = null;

function makeTurn(role) {
    const wrap = document.createElement('div');
    wrap.className = `turn ${role}`;
    const who = document.createElement('div');
    who.className = 'who';
    who.textContent = role === 'user' ? 'You' : 'Robot';
    const bubble = document.createElement('div');
    bubble.className = 'bubble';
    wrap.append(who, bubble);
    appendPinned(els.transcript, wrap);
    return bubble;
}

let lastRole = null;
let lastText = null;

relay.on('transcript', (payload) => {
    const role = payload.role === 'user' ? 'user' : 'bot';
    const text = payload.text ?? '';

    // Idempotent by design. The same line can arrive more than once — a revised
    // Ultravox transcript, a relay loopback, a re-publish — and the old
    // alternation logic turned every repeat into a duplicate bubble.
    if (role === lastRole && text === lastText) return;

    // A new bubble only when the speaker changes or the sender says so;
    // otherwise the existing bubble is updated in place as the text firms up.
    const speakerChanged = role !== lastRole;
    if (speakerChanged || payload.isNew) {
        if (role === 'user') userTurn = makeTurn('user');
        else botTurn = makeTurn('bot');
    }
    if (role === 'user' && !userTurn) userTurn = makeTurn('user');
    if (role === 'bot' && !botTurn) botTurn = makeTurn('bot');

    const target = role === 'user' ? userTurn : botTurn;
    if (target) target.textContent = text;

    lastRole = role;
    lastText = text;
    els.transcript.scrollTop = els.transcript.scrollHeight;
});

// ---------------- Activity + tasks ----------------
let logN = 0;
let taskN = 0;

function logLine(text) {
    const div = document.createElement('div');
    div.className = 'line';
    // Colour-code the three things worth spotting at a glance.
    if (/fail|error|unavailable|unreachable|gave up/i.test(text)) div.classList.add('is-error');
    else if (/^body →|motion/i.test(text)) div.classList.add('is-motion');
    else if (/^expression →/i.test(text)) div.classList.add('is-face');

    const ts = document.createElement('span');
    ts.className = 'ts';
    ts.textContent = new Date().toLocaleTimeString([], { hour12: false });
    const msg = document.createElement('span');
    msg.className = 'msg';
    msg.textContent = text;
    div.append(ts, msg);
    return div;
}

relay.on('log', (payload) => {
    const node = logLine(payload.text);
    if (payload.kind === 'task') {
        appendPinned(els.taskList, node);
        els.taskCount.textContent = ++taskN;
    } else {
        appendPinned(els.actionLog, node);
        els.logCount.textContent = ++logN;
    }
});

relay.connect();

// ---------------- ESP32-CAM (direct, via the backend proxy) ----------------
// The camera serves exactly one streaming client, which is why nothing here
// talks to it directly: the backend holds that single slot and re-broadcasts,
// so this dashboard, the display page and the ROS 2 node can all watch at once.
//
// An <img> pointed at a multipart/x-mixed-replace URL is the whole player --
// the browser decodes the MJPEG itself. It needs no power-on and no display
// page, so the operator can see through the robot's eyes before waking it.
const ESP32_STREAM_URL = '/api/camera/stream';
let esp32Retry = null;

function showEsp32(on) {
    els.camFrame?.classList.toggle('esp32', on);
    els.camFrame?.classList.toggle('live', on);
}

function startEsp32Cam() {
    const img = els.esp32Cam;
    if (!img) return;

    // A fresh query string each attempt: without it the browser will happily
    // re-attach to the dead stream sitting in its cache.
    img.src = `${ESP32_STREAM_URL}?r=${Date.now()}`;

    img.onload = () => { clearTimeout(esp32Retry); showEsp32(true); };
    img.onerror = () => {
        showEsp32(false);
        // The camera drops off Wi-Fi regularly; keep trying rather than
        // leaving a dead pane until someone reloads the dashboard.
        clearTimeout(esp32Retry);
        esp32Retry = setTimeout(startEsp32Cam, 5000);
    };
}

(async () => {
    try {
        const res = await fetch('/api/camera/config');
        if (!res.ok) return;
        const cfg = await res.json();
        if (!cfg.configured) return;   // no ESP32 — leave the WebRTC path alone
        startEsp32Cam();
    } catch (e) { /* dashboard still works without a camera */ }
})();

// ---------------- WebRTC camera receiver ----------------
let rtcPeerConnection = null;

relay.on('open', () => relay.publish('webrtc_request', {}));

relay.on('webrtc_offer', async (payload) => {
    if (!payload.offer) return;
    if (rtcPeerConnection) rtcPeerConnection.close();

    rtcPeerConnection = new RTCPeerConnection({
        iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });

    rtcPeerConnection.onicecandidate = (e) => {
        if (e.candidate) relay.publish('webrtc_ice_control', { candidate: e.candidate });
    };

    rtcPeerConnection.ontrack = (e) => {
        if (els.remoteVideo && e.streams && e.streams[0]) {
            els.remoteVideo.srcObject = e.streams[0];
            // Don't clear the 'esp32' class: when the robot's own camera is
            // live it is the authoritative view, and the display page may be
            // sending its laptop webcam instead. Showing that here would put a
            // picture of the operator's room where the robot's eyes belong.
            if (!els.camFrame?.classList.contains('esp32')) {
                els.camFrame?.classList.add('live');
            }
        }
    };

    try {
        await rtcPeerConnection.setRemoteDescription(new RTCSessionDescription(payload.offer));
        const answer = await rtcPeerConnection.createAnswer();
        await rtcPeerConnection.setLocalDescription(answer);
        relay.publish('webrtc_answer', { answer });
    } catch (e) {
        console.error('WebRTC offer handling error:', e);
    }
});

relay.on('webrtc_ice_face', async (payload) => {
    if (rtcPeerConnection && payload.candidate) {
        try {
            await rtcPeerConnection.addIceCandidate(new RTCIceCandidate(payload.candidate));
        } catch (e) {
            console.error('WebRTC ice error:', e);
        }
    }
});
