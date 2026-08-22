// ============================================================
// Robot Control Dashboard
// Conversational core + 16 FPS Face Recognition + Motion Twin Remote
// ============================================================

import { relay } from './relay.js';
import { MOTIONS, MOTION_BY_ID, MOTION_CATEGORIES } from './motions.js';
import { EXPRESSIONS } from './face-renderer.js';
import { SYSTEM_PROMPT } from './config.js';
import { buildTools } from './tools.js';
import { FaceEngine } from './faces.js';
import { PeopleStore } from './people-store.js';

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
    camNote: $('camNote'),
    modeNote: $('modeNote'),
};

let isPowerOn = true;
let isMuted = false;
let logN = 0;
let taskN = 0;

/** Replace a container's contents, dropping any .empty placeholder. */
function clearEmpty(el) {
    if (!el) return;
    const ph = el.querySelector('.empty');
    if (ph) ph.remove();
}

/** Keep a scroll container pinned to the bottom only if it already was. */
function appendPinned(el, node, max = 400) {
    if (!el || !node) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    clearEmpty(el);
    el.appendChild(node);
    while (el.children.length > max) el.removeChild(el.firstChild);
    if (atBottom) el.scrollTop = el.scrollHeight;
}

function logLine(text) {
    const div = document.createElement('div');
    div.className = 'line';
    if (/fail|error|unavailable|unreachable|gave up/i.test(text)) div.classList.add('is-error');
    else if (/^body →|motion|wave/i.test(text)) div.classList.add('is-motion');
    else if (/^expression →|face|👤|🧠/i.test(text)) div.classList.add('is-face');

    const ts = document.createElement('span');
    ts.className = 'ts';
    ts.textContent = new Date().toLocaleTimeString([], { hour12: false });
    const msg = document.createElement('span');
    msg.className = 'msg';
    msg.textContent = text;
    div.append(ts, msg);
    return div;
}

function appendLog(text) {
    const node = logLine(text);
    appendPinned(els.actionLog, node);
    if (els.logCount) els.logCount.textContent = ++logN;
}

// ---------------- Face display mode ----------------
els.modeBtns?.forEach((btn) => {
    btn.addEventListener('click', () => {
        els.modeBtns.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        relay.publish('display_mode', { mode: btn.dataset.mode });
    });
});

// ---------------- Motion library ----------------
const motionTiles = new Map();
for (const cat of MOTION_CATEGORIES) {
    const inCat = MOTIONS.filter((m) => m.cat === cat.id);
    if (!inCat.length || !els.motionLibrary) continue;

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
        b.addEventListener('click', () => {
            relay.publish('test_motion', { motion: m.id });
            appendLog(`body → ${m.id}`);
        });
        grid.appendChild(b);
        motionTiles.set(m.id, b);
    }
    els.motionLibrary.appendChild(grid);
}

els.motionSearch?.addEventListener('input', (ev) => {
    const q = ev.target.value.trim().toLowerCase();
    for (const [id, btn] of motionTiles) {
        const m = MOTION_BY_ID[id];
        const hit = !q || id.includes(q) ||
            m.label.toLowerCase().includes(q) || m.desc.toLowerCase().includes(q);
        btn.style.display = hit ? '' : 'none';
    }
    for (const cat of MOTION_CATEGORIES) {
        const grid = els.motionLibrary.querySelector(`.motion-grid[data-cat="${cat.id}"]`);
        const label = els.motionLibrary.querySelector(`.cat-label[data-cat="${cat.id}"]`);
        if (!grid || !label) continue;
        const any = [...grid.children].some((c) => c.style.display !== 'none');
        grid.style.display = any ? '' : 'none';
        label.style.display = any ? '' : 'none';
    }
});

els.stopMotionBtn?.addEventListener('click', () => {
    relay.publish('test_motion', { motion: 'stand' });
    appendLog('body → stand');
});

relay.on('motion', (payload) => {
    if (!payload?.motion || !els.nowMotion) return;
    const m = MOTION_BY_ID[payload.motion];
    els.nowMotion.textContent = m ? `${m.emoji} ${m.label}` : payload.motion;
    for (const [id, btn] of motionTiles) btn.classList.toggle('active', id === payload.motion);
});

// ---------------- Expression ----------------
const exprTiles = new Map();
for (const e of EXPRESSIONS) {
    if (!els.exprRow) break;
    const b = document.createElement('button');
    b.className = 'e-btn';
    b.type = 'button';
    b.textContent = e;
    b.addEventListener('click', () => {
        relay.publish('set_expression', { emotion: e });
        appendLog(`expression → ${e}`);
    });
    els.exprRow.appendChild(b);
    exprTiles.set(e, b);
}
relay.on('expression', (payload) => {
    if (!payload?.emotion) return;
    for (const [name, btn] of exprTiles) btn.classList.toggle('active', name === payload.emotion);
});

// ---------------- Simulation view ----------------
els.camBtns?.forEach((btn) => {
    btn.addEventListener('click', () => {
        els.camBtns.forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        relay.publish('sim_view', { preset: btn.dataset.cam });
    });
});

let follow = true;
els.followBtn?.addEventListener('click', () => {
    follow = !follow;
    els.followBtn.setAttribute('aria-pressed', String(follow));
    relay.publish('sim_follow', { on: follow });
});

let gridOn = true;
els.gridBtn?.addEventListener('click', () => {
    gridOn = !gridOn;
    els.gridBtn.setAttribute('aria-pressed', String(gridOn));
    relay.publish('sim_grid', { on: gridOn });
});

els.recenterBtn?.addEventListener('click', () => relay.publish('sim_recenter', {}));

let camOn = false;
els.camToggleBtn?.addEventListener('click', () => {
    camOn = !camOn;
    els.camToggleBtn.setAttribute('aria-pressed', String(camOn));
    relay.publish('show_camera', { on: camOn });
});

// ---------------- WebSpeech TTS ----------------
let voiceCache = [];
function refreshVoices() {
    try {
        const v = window.speechSynthesis?.getVoices?.() || [];
        if (v.length) voiceCache = v;
    } catch (e) {}
}
refreshVoices();
if (window.speechSynthesis) {
    window.speechSynthesis.addEventListener?.('voiceschanged', refreshVoices);
}

function pickVoice() {
    if (!voiceCache.length) refreshVoices();
    const PREFERRED_VOICES = [
        'Microsoft Aria Online (Natural)',
        'Microsoft Jenny Online (Natural)',
        'Microsoft Sonia Online (Natural)',
        'Google US English',
        'Samantha',
    ];
    return PREFERRED_VOICES.map((n) => voiceCache.find((v) => v.name.includes(n))).find(Boolean)
        || voiceCache.find((v) => v.lang === 'en-US')
        || voiceCache.find((v) => v.lang?.startsWith('en'))
        || null;
}

function controlSpeak(text) {
    if (isMuted || !window.speechSynthesis) return Promise.resolve();
    return new Promise((resolve) => {
        const clean = String(text || '')
            .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
            .replace(/[*_`#]/g, '')
            .replace(/\s+/g, ' ')
            .trim();
        if (!clean) return resolve();

        const synth = window.speechSynthesis;
        synth.cancel();

        const u = new SpeechSynthesisUtterance(clean);
        u.voice = pickVoice();
        u.rate = 1.05;
        u.pitch = 1.0;

        u.onend = () => resolve();
        u.onerror = () => resolve();

        setTimeout(() => synth.speak(u), 40);
    });
}

function toJsonSchema(decl) {
    if (!decl || typeof decl !== "object") return { type: "object" };
    const out = { type: (decl.type || "object").toLowerCase() };
    if (decl.description) out.description = decl.description;
    if (decl.enum) out.enum = decl.enum;
    if (decl.properties) {
        out.properties = {};
        for (const [k, v] of Object.entries(decl.properties)) {
            out.properties[k] = toJsonSchema(v);
        }
    }
    if (decl.required) out.required = decl.required;
    return out;
}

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

let controlHistory = [{ role: "system", content: SYSTEM_PROMPT }];

function setPowerState(on) {
    isPowerOn = on;
    if (els.statusPill) els.statusPill.dataset.state = isPowerOn ? 'online' : 'offline';
    if (els.statusText) els.statusText.textContent = isPowerOn ? 'Online' : 'Offline';
    if (els.brainPill) els.brainPill.dataset.state = isPowerOn ? 'online' : 'offline';
    if (els.brainText) els.brainText.textContent = isPowerOn ? 'Chat + Voice Output' : 'no brain';
    if (els.powerBtn) {
        els.powerBtn.textContent = isPowerOn ? 'Power off' : 'Power on';
        els.powerBtn.classList.toggle('danger', isPowerOn);
        els.powerBtn.classList.toggle('primary', !isPowerOn);
    }
    relay.publish('power', { on: isPowerOn });
    relay.publish('status', { state: isPowerOn ? 'online' : 'offline' });
}

// ---------------- Power & Mute ----------------
els.powerBtn?.addEventListener('click', () => {
    setPowerState(!isPowerOn);
});

els.muteBtn?.addEventListener('click', () => {
    isMuted = !isMuted;
    els.muteBtn.textContent = isMuted ? 'Unmute voice' : 'Mute voice';
    els.muteBtn.classList.toggle('active', isMuted);
    relay.publish('mute', { muted: isMuted });
    appendLog(`voice output ${isMuted ? 'muted' : 'unmuted'}`);
});

// ---------------- Conversation Turns UI ----------------
let userTurn = null;
let botTurn = null;
let lastRole = null;
let lastText = null;

function makeTurn(role) {
    if (!els.transcript) return document.createElement('div');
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

els.clearConvoBtn?.addEventListener('click', () => {
    if (els.transcript) els.transcript.innerHTML = '<div class="empty">Cleared.</div>';
    controlHistory = [{ role: "system", content: SYSTEM_PROMPT }];
    userTurn = null;
    botTurn = null;
    lastRole = null;
    lastText = null;
});

// ---------------- Conversational Intelligence Engine ----------------
async function handleControlChat(text) {
    if (!text || !text.trim()) return;
    const utterance = text.trim();

    if (!isPowerOn) setPowerState(true);

    const userBubble = makeTurn('user');
    userBubble.textContent = utterance;
    userTurn = userBubble;
    lastRole = 'user';
    lastText = utterance;

    const botBubble = makeTurn('bot');
    botBubble.textContent = 'Thinking…';
    botTurn = botBubble;
    lastRole = 'bot';
    lastText = 'Thinking…';

    controlHistory.push({ role: 'user', content: utterance });
    if (controlHistory.length > 25) {
        controlHistory = [controlHistory[0], ...controlHistory.slice(-24)];
    }

    try {
        const res = await fetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                messages: controlHistory,
                tools: getNvidiaTools(),
                temperature: 0.3,
            }),
        });

        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            botBubble.textContent = `(Error: ${err.error || res.statusText})`;
            return;
        }

        const data = await res.json();
        const calls = data.tool_calls || [];

        if (calls.length) {
            controlHistory.push({
                role: 'assistant',
                content: data.text || '',
                tool_calls: calls,
            });

            for (const c of calls) {
                const name = c.function?.name;
                let args = {};
                try { args = JSON.parse(c.function?.arguments || '{}'); } catch (e) { args = {}; }

                let result = { status: 'ok' };
                if (name === 'remember_person') {
                    const personName = String(args.name || '').trim();
                    if (personName) {
                        const desc = faceEngine.captureDescriptor();
                        if (desc) {
                            await peopleStore.savePerson(personName, desc);
                            await faceEngine.refreshMatcher();
                            lastGreeted.set(personName, Date.now());
                            appendLog(`🧠 remembered person: ${personName}`);
                            result = { status: 'success', remembered: personName };
                        } else {
                            result = { status: 'error', reason: 'no face clearly visible right now' };
                        }
                    }
                } else if (name === 'perform_motion' && args.motion) {
                    relay.publish('motion', { motion: args.motion });
                    appendLog(`body → ${args.motion}`);
                    result = { status: 'success', motion: args.motion };
                } else if (name === 'set_expression' && (args.emotion || args.expression)) {
                    const emo = args.emotion || args.expression;
                    relay.publish('expression', { emotion: emo });
                    appendLog(`expression → ${emo}`);
                    result = { status: 'success', emotion: emo };
                }

                controlHistory.push({
                    role: 'tool',
                    tool_call_id: c.id,
                    content: JSON.stringify(result),
                });
            }

            // Follow-up completion turn
            const followRes = await fetch('/api/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    messages: controlHistory,
                    temperature: 0.3,
                }),
            });
            if (followRes.ok) {
                const followData = await followRes.json();
                const reply = followData.text || '';
                if (reply) {
                    botBubble.textContent = reply;
                    lastText = reply;
                    controlHistory.push({ role: 'assistant', content: reply });
                    await controlSpeak(reply);
                }
            }
            return;
        }

        const reply = data.text || '(No text response)';
        botBubble.textContent = reply;
        lastText = reply;
        controlHistory.push({ role: 'assistant', content: reply });
        await controlSpeak(reply);

    } catch (e) {
        botBubble.textContent = `(Connection error: ${e.message})`;
    }
}

els.composer?.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = els.textInput.value.trim();
    if (!text) return;
    els.textInput.value = '';
    handleControlChat(text);
});

// ---------------- 16 FPS Face Recognition Engine ----------------
const peopleStore = new PeopleStore();
const lastGreeted = new Map();
let currentVisitor = null;

const faceEngine = new FaceEngine({
    store: peopleStore,
    onLog: (text) => appendLog(text),
    onFaceBox: (box) => {
        // Active tracking box
    },
    onPersonChange: (who) => {
        handleFaceChange(who);
    },
});

async function handleFaceChange(who) {
    currentVisitor = who;
    if (who === null) return;

    if (!isPowerOn) setPowerState(true);

    if (who === 'unknown') {
        appendLog('👤 unfamiliar face detected in view');
        const greetingText = "Hi! What's your name?";
        relay.publish('motion', { motion: 'wave_hello' });
        relay.publish('expression', { emotion: 'happy' });

        const turn = makeTurn('bot');
        turn.textContent = greetingText;
        lastRole = 'bot';
        lastText = greetingText;
        controlHistory.push({ role: 'assistant', content: greetingText });

        await controlSpeak(greetingText);
        return;
    }

    appendLog(`👤 recognized ${who}`);
    peopleStore.touch(who);

    const now = Date.now();
    if (now - (lastGreeted.get(who) || 0) < 60000) return;
    lastGreeted.set(who, now);

    const person = (await peopleStore.loadAll()).find((p) => p.name === who);
    const detail = person?.notes?.length ? ` ${person.notes.join('; ')}` : '';
    const greet = `Hi ${who}! Great to see you again!${detail}`;

    relay.publish('motion', { motion: 'wave_hello' });
    relay.publish('expression', { emotion: 'happy' });

    const turn = makeTurn('bot');
    turn.textContent = greet;
    lastRole = 'bot';
    lastText = greet;
    controlHistory.push({ role: 'assistant', content: greet });

    await controlSpeak(greet);
}

// ---------------- ESP32-CAM Ingest & Face Engine Boot ----------------
const ESP32_STREAM_URL = '/api/camera/stream';
let esp32Retry = null;

function showEsp32(on) {
    els.camFrame?.classList.toggle('esp32', on);
    els.camFrame?.classList.toggle('live', on);
    if (els.camNote) {
        els.camNote.textContent = on ? 'ESP32-CAM live' : 'ESP32-CAM disconnected';
    }
}

function startEsp32Cam() {
    const img = els.esp32Cam;
    if (!img) return;

    if (els.camNote) els.camNote.textContent = 'ESP32-CAM connecting...';
    img.src = `${ESP32_STREAM_URL}?r=${Date.now()}`;

    img.onload = async () => {
        clearTimeout(esp32Retry);
        showEsp32(true);
        if (!faceEngine.ready) {
            appendLog('ESP32 stream connected — initializing 16 FPS Face Recognition…');
            const ok = await faceEngine.init();
            if (ok) {
                faceEngine.start(img);
                appendLog('face engine ready — 16 fps detection active on ESP32-CAM');
            }
        }
    };

    img.onerror = () => {
        showEsp32(false);
        clearTimeout(esp32Retry);
        esp32Retry = setTimeout(startEsp32Cam, 4000);
    };
}

(async () => {
    try {
        const res = await fetch('/api/camera/config');
        if (!res.ok) return;
        const cfg = await res.json();
        if (cfg.configured) {
            startEsp32Cam();
        }
    } catch (e) {}
})();

// Mode indicator
(async () => {
    try {
        const res = await fetch('/api/mode');
        if (!res.ok) return;
        const m = await res.json();
        if (els.modeNote) {
            els.modeNote.textContent = `brain policy ${m.mode} · ${m.nvidia_model}`;
        }
    } catch (e) {}
})();

relay.connect();
setPowerState(true);
