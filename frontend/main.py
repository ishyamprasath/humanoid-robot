import os
import json
import asyncio
import aiohttp
import sys
from datetime import datetime
from pathlib import Path
from fastapi import FastAPI, Request, WebSocket
from fastapi.responses import HTMLResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware

# start.bat runs this from inside frontend/ (module `main`), while uvicorn is
# usually pointed at `frontend.main` from the repo root. Only one of these two
# import forms resolves in each case.
try:
    from .esp32_cam import BOUNDARY as CAM_BOUNDARY, Esp32Cam
except ImportError:
    from esp32_cam import BOUNDARY as CAM_BOUNDARY, Esp32Cam

app = FastAPI()
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Get the path to this file's folder (frontend folder)
ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
# Logs are now stored in the root logs directory
PARENT_DIR = os.path.dirname(ROOT_DIR)
LOGS_DIR = os.path.join(PARENT_DIR, "logs")
CONV_DIR = os.path.join(LOGS_DIR, "conv-log")
TASK_DIR = os.path.join(LOGS_DIR, "task-log")
ACT_DIR = os.path.join(LOGS_DIR, "actions-log")

# Ensure directories exist
for d in [CONV_DIR, TASK_DIR, ACT_DIR]:
    os.makedirs(d, exist_ok=True)

RELAY_CLIENTS = set()
LATEST_STATE = {}

# Parse environment variables from both frontend/.env and root .env
ENV_VARS = {}

def load_env(env_path):
    if os.path.exists(env_path):
        with open(env_path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    parts = line.split("=", 1)
                    if len(parts) == 2:
                        ENV_VARS[parts[0].strip()] = parts[1].strip().strip("\"'")

# Load root .env first, then frontend .env (overwriting with frontend-specific config if present)
parent_dir = os.path.dirname(ROOT_DIR)
load_env(os.path.join(parent_dir, ".env"))
load_env(os.path.join(ROOT_DIR, ".env"))

# =====================================================================
# Voice brains.
#
#   ultravox — realtime speech-to-speech over WebRTC. Best experience:
#              natural barge-in, sub-second turns. Needs a live subscription.
#   nvidia   — browser SpeechRecognition -> NVIDIA chat completions (with real
#              tool calling) -> browser speechSynthesis. Slower and turn-based,
#              but it runs on the NVIDIA key alone.
#   auto     — try Ultravox, fall back to nvidia if the call can't be created.
#              This is the default because Ultravox quota runs out mid-demo.
#
# Gemini Live and the old local-LLM mode are gone. Two brains is the limit: the
# earlier three-brain setup meant a failure in one silently became a different
# one, which is exactly why the fallback here is explicit and announced on
# screen rather than silent.
# =====================================================================
VALID_MODES = ("ultravox", "nvidia", "auto")

# Ultravox is switched OFF at the source. The code below is left exactly as it
# was -- minting, quota guards, the client session -- so it can be switched back
# on with one line, but with this false nothing can reach it: /api/mode reports
# the key as absent, /api/ultravox refuses, and every mode collapses to nvidia.
# The brain is now: browser SpeechRecognition -> NVIDIA chat completions with
# real tool calling -> browser speechSynthesis.
ULTRAVOX_ENABLED = str(
    ENV_VARS.get("ULTRAVOX_ENABLED") or os.environ.get("ULTRAVOX_ENABLED") or "false"
).strip().lower() in ("1", "true", "yes", "on")
# Defaults to nvidia: the Ultravox subscription keeps hitting "Set up your
# subscription to make more calls", and a brain that always works beats a
# better brain that intermittently doesn't.
ROBOT_MODE = (ENV_VARS.get("ROBOT_MODE") or os.environ.get("ROBOT_MODE") or "nvidia").lower()
if ROBOT_MODE not in VALID_MODES:
    print(f"[Robot] WARNING: ROBOT_MODE={ROBOT_MODE!r} is not one of {VALID_MODES}; using 'auto'.")
    ROBOT_MODE = "auto"

# With Ultravox off there is only one brain, so "auto" and "ultravox" would both
# be lies. Collapse them here rather than in the client: the browser asks the
# server which brains exist, and a single answer keeps the two in agreement.
if not ULTRAVOX_ENABLED and ROBOT_MODE != "nvidia":
    print(f"[Robot] ULTRAVOX_ENABLED=false — forcing mode {ROBOT_MODE!r} -> 'nvidia'")
    ROBOT_MODE = "nvidia"

ULTRAVOX_MODEL = ENV_VARS.get("ULTRAVOX_MODEL") or "fixie-ai/ultravox"
ULTRAVOX_VOICE = ENV_VARS.get("ULTRAVOX_VOICE") or "Mark"

# =====================================================================
# Quota guards.
#
# An Ultravox call bills for as long as it stays open, and the two ways to
# waste a plan are (a) a forgotten tab holding a live call and (b) something
# minting calls in a loop. Both are handled here rather than trusted to the
# client, because the client is the thing that might be looping.
# =====================================================================
ULTRAVOX_MAX_DURATION = ENV_VARS.get("ULTRAVOX_MAX_DURATION") or "600s"
ULTRAVOX_IDLE_HANGUP = int(ENV_VARS.get("ULTRAVOX_IDLE_HANGUP") or 45)

# Minimum seconds between two call creations. A reconnect storm or a double
# Power On click would otherwise mint a call per attempt.
MINT_MIN_INTERVAL = 6.0
_mint_state = {"last": 0.0, "count": 0}

print(f"[Robot] Unified Robot Backend starting up — mode={ROBOT_MODE}")


@app.get("/api/mode")
async def get_mode():
    """Which brains the client may use. Lets the face device skip Ultravox
    entirely when it isn't configured, instead of failing a call to find out."""
    return {
        "mode": ROBOT_MODE,
        # Reported false while the switch is off even though the key is still in
        # .env, because this is the flag the client uses to decide whether to try
        # a call at all. "Configured" here means "usable", not "present".
        "ultravox_configured": ULTRAVOX_ENABLED and bool(
            ENV_VARS.get("ULTRAVOX_API_KEY") or ENV_VARS.get("VITE_ULTRAVOX_API_KEY")),
        "ultravox_enabled": ULTRAVOX_ENABLED,
        "nvidia_configured": bool(ENV_VARS.get("NVIDIA_API_KEY") or os.environ.get("NVIDIA_API_KEY")),
        "ultravox_model": ULTRAVOX_MODEL,
        "nvidia_model": ENV_VARS.get("NVIDIA_MODEL") or "nvidia/nemotron-3.5-lightning-30b-a3b",
        "ultravox_max_duration": ULTRAVOX_MAX_DURATION,
        "ultravox_idle_hangup_s": ULTRAVOX_IDLE_HANGUP,
        "calls_minted": _mint_state["count"],
    }


@app.post("/api/ultravox")
async def create_ultravox_call(request: Request):
    """Mint an Ultravox call server-side.

    The API key deliberately never reaches the browser — the client only ever
    receives the single-use joinUrl this returns.
    """
    # Hard stop before anything is minted or billed. Left as an early return so
    # the whole implementation below stays readable and reversible.
    if not ULTRAVOX_ENABLED:
        return JSONResponse(status_code=503, content={
            "error": "Ultravox is disabled — the NVIDIA brain is the only one in use. "
                     "Set ULTRAVOX_ENABLED=true in .env to turn it back on."
        })

    try:
        data = await request.json()
        system_prompt = data.get("systemPrompt", "")
        model = data.get("model") or ULTRAVOX_MODEL
        voice = data.get("voice") or ULTRAVOX_VOICE

        api_key = ENV_VARS.get("ULTRAVOX_API_KEY") or ENV_VARS.get("VITE_ULTRAVOX_API_KEY", "")
        if not api_key:
            return JSONResponse(status_code=400, content={
                "error": "ULTRAVOX_API_KEY not found — add it to .env and restart the server"
            })

        # Rate limit. Nothing legitimate needs two calls within a few seconds,
        # and a client retry loop could otherwise chew through the plan in
        # under a minute.
        now = asyncio.get_event_loop().time()
        since = now - _mint_state["last"]
        if since < MINT_MIN_INTERVAL:
            wait = round(MINT_MIN_INTERVAL - since, 1)
            print(f"[Ultravox] mint refused — only {round(since, 1)}s since the last call")
            return JSONResponse(status_code=429, content={
                "error": f"call was created {round(since, 1)}s ago; wait {wait}s "
                         f"(quota guard, not an Ultravox error)"
            })

        url = "https://api.ultravox.ai/api/calls"
        headers = {"X-API-Key": api_key, "Content-Type": "application/json"}
        payload = {
            "systemPrompt": system_prompt,
            "model": model,
            # Hard ceiling: a tab left open overnight cannot bill overnight.
            "maxDuration": ULTRAVOX_MAX_DURATION,
            # Ultravox hangs up on its own after silence. This is the single
            # most effective quota guard, because it does not depend on the
            # browser still being alive to notice.
            "inactivityMessages": [
                {"duration": f"{ULTRAVOX_IDLE_HANGUP}s",
                 "message": "Still there?"},
                {"duration": "15s",
                 "message": "I'll go quiet for now — say hey when you need me.",
                 "endBehavior": "END_BEHAVIOR_HANG_UP_SOFT"},
            ],
            # Nothing here needs a recording, and not storing one is both
            # cheaper and less to explain.
            "recordingEnabled": False,
        }

        selected_tools = data.get("selectedTools")
        if selected_tools:
            payload["selectedTools"] = selected_tools
        if voice:
            payload["voice"] = voice

        async with aiohttp.ClientSession() as session:
            async with session.post(url, headers=headers, json=payload) as resp:
                body = await resp.text()
                if resp.status not in (200, 201):
                    print(f"[Ultravox] call creation failed ({resp.status}): {body[:400]}")
                    return JSONResponse(status_code=resp.status,
                                        content={"error": f"Ultravox API error: {body}"})
                result = json.loads(body)
                _mint_state["last"] = now
                _mint_state["count"] += 1
                print(f"[Ultravox] call #{_mint_state['count']} created · id={result.get('callId')} "
                      f"model={model} voice={voice} tools={len(selected_tools or [])} "
                      f"maxDuration={ULTRAVOX_MAX_DURATION} idleHangup={ULTRAVOX_IDLE_HANGUP}s")
                return result
    except Exception as e:
        print(f"[Ultravox] call creation raised: {e}")
        return JSONResponse(status_code=500, content={"error": str(e)})


# =====================================================================
# NVIDIA brain — the fallback voice pipeline and the reasoning endpoint.
#
# Two entry points, both server-side so NVIDIA_API_KEY stays off the wire:
#   /api/chat   full conversation turn WITH tool calling — this is what makes
#               the nvidia voice mode able to set expressions and fire motions.
#   /api/think  one-shot text reasoning, no tools, no conversation.
# =====================================================================
NVIDIA_URL = ENV_VARS.get("NVIDIA_URL") or "https://integrate.api.nvidia.com/v1/chat/completions"
NVIDIA_MODEL = ENV_VARS.get("NVIDIA_MODEL") or "nvidia/nemotron-3.5-lightning-30b-a3b"


async def nvidia_post(payload: dict, timeout_s: float = 120.0):
    """POST to NVIDIA and return (status, parsed_json_or_text)."""
    api_key = ENV_VARS.get("NVIDIA_API_KEY") or os.environ.get("NVIDIA_API_KEY", "")
    if not api_key:
        return 400, {"error": "NVIDIA_API_KEY not configured"}

    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    timeout = aiohttp.ClientTimeout(total=timeout_s)
    async with aiohttp.ClientSession(timeout=timeout) as session:
        async with session.post(NVIDIA_URL, headers=headers, json=payload) as resp:
            body = await resp.text()
            if resp.status != 200:
                print(f"[NVIDIA] error {resp.status}: {body[:400]}")
                return resp.status, {"error": body}
            return 200, json.loads(body)


@app.post("/api/chat")
async def chat(request: Request):
    """One conversation turn against NVIDIA, with OpenAI-style tool calling.

    The client owns the message history and executes the tools, exactly as it
    does for Ultravox — this endpoint is a thin, stateless relay so the two
    brains stay interchangeable behind the same tool dispatch.
    """
    try:
        data = await request.json()
        messages = data.get("messages")
        if not isinstance(messages, list) or not messages:
            return JSONResponse(status_code=400, content={"error": "messages[] required"})

        payload = {
            "model": data.get("model") or NVIDIA_MODEL,
            "messages": messages,
            "temperature": float(data.get("temperature", 0.6)),
            # A reasoning model bills its chain of thought against this budget,
            # so a tight cap gets spent thinking and returns empty content.
            "max_tokens": int(data.get("max_tokens", 3072)),
        }
        tools = data.get("tools")
        if tools:
            payload["tools"] = tools
            payload["tool_choice"] = data.get("tool_choice", "auto")

        status, result = await nvidia_post(payload)
        if status != 200:
            return JSONResponse(status_code=status, content=result)

        choice = (result.get("choices") or [{}])[0]
        message = choice.get("message") or {}
        finish = choice.get("finish_reason")
        text = (message.get("content") or "").strip()
        tool_calls = message.get("tool_calls") or []

        # When the model decides to call tools it returns empty content and
        # finish_reason=tool_calls; the client runs them and calls back with the
        # results to get the words. That round trip is normal, not an error.
        if not text and not tool_calls:
            reasoning = (message.get("reasoning_content") or message.get("reasoning") or "").strip()
            print(f"[NVIDIA] chat produced nothing (finish={finish}, reasoning={len(reasoning)} chars)")

        print(f"[NVIDIA] chat · finish={finish} · {len(text)} chars · {len(tool_calls)} tool call(s)"
              + (f" -> {', '.join(t.get('function', {}).get('name', '?') for t in tool_calls)}" if tool_calls else ""))

        return {
            "text": text,
            "tool_calls": tool_calls,
            "finish_reason": finish,
            "model": payload["model"],
        }
    except Exception as e:
        print(f"[NVIDIA] chat raised: {e}")
        return JSONResponse(status_code=500, content={"error": str(e)})


@app.post("/api/think")
async def think(request: Request):
    try:
        data = await request.json()
        prompt = (data.get("prompt") or "").strip()
        if not prompt:
            return JSONResponse(status_code=400, content={"error": "empty prompt"})

        system = data.get("system") or (
            "You are the deliberative planning lobe of a humanoid robot. Answer "
            "concisely and concretely. When asked for a movement routine, reply "
            "with motion ids from the robot's catalogue, one per line, in order."
        )
        payload = {
            "model": data.get("model") or NVIDIA_MODEL,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": prompt},
            ],
            "temperature": float(data.get("temperature", 0.4)),
            # Generous by default: the configured model is a *reasoning* model
            # whose chain of thought is billed against this budget, so a tight
            # cap gets spent thinking and returns empty content.
            "max_tokens": int(data.get("max_tokens", 3072)),
        }

        status, result = await nvidia_post(payload)
        if status != 200:
            return JSONResponse(status_code=status, content=result)

        choice = (result.get("choices") or [{}])[0]
        message = choice.get("message") or {}
        text = (message.get("content") or "").strip()
        finish = choice.get("finish_reason")

        if not text:
            # Ran out of budget mid-thought. Say so rather than handing back an
            # empty string that looks like a successful answer.
            reasoning = (message.get("reasoning_content") or message.get("reasoning") or "").strip()
            print(f"[NVIDIA] think: empty content (finish={finish}), reasoning={len(reasoning)} chars")
            return {
                "text": "",
                "model": payload["model"],
                "finish_reason": finish,
                "reasoning": reasoning,
                "warning": (
                    "model produced no final answer — its reasoning used the whole "
                    "token budget; retry with a larger max_tokens"
                    if finish == "length" else "model returned empty content"
                ),
            }

        return {"text": text, "model": payload["model"], "finish_reason": finish}
    except Exception as e:
        print(f"[NVIDIA] think raised: {e}")
        return JSONResponse(status_code=500, content={"error": str(e)})


@app.post("/api/log/conversation")
async def log_conversation(request: Request):
    try:
        data = await request.json()
        session_id = str(data.get("sessionId", "unknown"))
        timestamp = data.get("timestamp")
        content = data.get("content", {})
        
        date_str = datetime.fromtimestamp(timestamp / 1000.0).strftime('%H:%M:%S') if timestamp else datetime.now().strftime('%H:%M:%S')
        
        log_path = os.path.join(CONV_DIR, f"session-{session_id}.txt")
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(f"[{date_str}] {content.get('role', 'unknown').upper()}: {content.get('text', '')}\n")

        return {"status": "ok"}
    except Exception as e:
        return JSONResponse(status_code=400, content={"error": str(e)})

@app.post("/api/log/task")
async def log_task(request: Request):
    try:
        data = await request.json()
        session_id = str(data.get("sessionId", "unknown"))
        timestamp = data.get("timestamp")
        content = data.get("content", {})
        
        date_str = datetime.fromtimestamp(timestamp / 1000.0).strftime('%H:%M:%S') if timestamp else datetime.now().strftime('%H:%M:%S')
        
        log_path = os.path.join(TASK_DIR, f"session-{session_id}.txt")
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(f"[{date_str}] [{content.get('event', 'unknown').upper()}] {content.get('message', '')}\n")
        return {"status": "ok"}
    except Exception as e:
        return JSONResponse(status_code=400, content={"error": str(e)})

@app.post("/api/log/action")
async def log_action(request: Request):
    try:
        data = await request.json()
        session_id = str(data.get("sessionId", "unknown"))
        timestamp = data.get("timestamp")
        content = data.get("content", {})
        
        date_str = datetime.fromtimestamp(timestamp / 1000.0).strftime('%H:%M:%S') if timestamp else datetime.now().strftime('%H:%M:%S')
        
        log_path = os.path.join(ACT_DIR, f"session-{session_id}.txt")
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(f"[{date_str}] [{content.get('type', 'unknown').upper()}] {content.get('message', '')}\n")
        return {"status": "ok"}
    except Exception as e:
        return JSONResponse(status_code=400, content={"error": str(e)})

# =====================================================================
# ESP32-CAM — the robot's eyes.
#
# The camera is on the robot, not the laptop, so the display page and the
# `esp32_cam` ROS 2 node both want the same feed. The ESP32's web server can
# only hold one streaming client at a time, so the backend takes that single
# slot and fans frames out locally (see esp32_cam.py).
#
# Going through here also keeps the feed same-origin for the browser: the
# display draws the video into a canvas for face recognition, and a
# cross-origin frame would taint that canvas and break getImageData.
# =====================================================================
ESP32_CAM_HOST = (
    ENV_VARS.get("ESP32_CAM_HOST")
    or os.environ.get("ESP32_CAM_HOST")
    or ""
).strip()
ESP32_CAM_STREAM_URL = (ENV_VARS.get("ESP32_CAM_STREAM_URL") or "").strip()
ESP32_CAM_SNAPSHOT_URL = (ENV_VARS.get("ESP32_CAM_SNAPSHOT_URL") or "").strip()

camera = Esp32Cam(ESP32_CAM_HOST, ESP32_CAM_STREAM_URL, ESP32_CAM_SNAPSHOT_URL)
if ESP32_CAM_HOST:
    print(f"[Camera] ESP32-CAM configured at {camera.host} — proxying on /api/camera/stream")
else:
    print("[Camera] ESP32_CAM_HOST not set — the display falls back to the laptop webcam")


@app.get("/api/camera/config")
async def camera_config():
    """What the client should open, and whether it's worth opening.

    The display asks this before deciding between the ESP32 feed and the local
    webcam, so `configured` has to answer without touching the camera — a probe
    here would add seconds to page load.
    """
    return {"configured": bool(camera.host), **camera.status()}


@app.get("/api/camera/status")
async def camera_status():
    """Liveness, actually probed. Unlike /config this may take a moment: it
    opens the stream if nothing is watching, which is the only way to tell a
    camera that is off from one that simply has no viewers."""
    if not camera.host:
        return {"configured": False, "live": False, "reason": "ESP32_CAM_HOST not set"}
    frame = await camera.snapshot(timeout_s=8.0)
    return {"configured": True, "live": bool(frame), "bytes": len(frame) if frame else 0, **camera.status()}


@app.get("/api/camera/stream")
async def camera_stream():
    """MJPEG re-broadcast of the shared upstream feed. Any number of clients."""
    if not camera.host:
        return JSONResponse(status_code=503, content={"error": "ESP32_CAM_HOST not configured"})
    return StreamingResponse(
        camera.mjpeg(),
        media_type=f"multipart/x-mixed-replace; boundary={CAM_BOUNDARY}",
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate",
            "Pragma": "no-cache",
            "Connection": "close",
        },
    )


@app.get("/api/camera/snapshot")
async def camera_snapshot():
    """One JPEG — for ROS 2 nodes that poll, and for still captures."""
    if not camera.host:
        return JSONResponse(status_code=503, content={"error": "ESP32_CAM_HOST not configured"})
    frame = await camera.snapshot()
    if not frame:
        return JSONResponse(status_code=504, content={"error": "no frame from camera", "detail": camera.last_error})
    return Response(content=frame, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


@app.on_event("shutdown")
async def _close_camera():
    await camera.stop()


@app.websocket("/relay")
async def relay_endpoint(websocket: WebSocket):
    await websocket.accept()
    # A dashboard opening mid-conversation needs the current state, so the last
    # status is cached and replayed. Only replay it while another client is
    # actually still connected: a cached "online" from a display device whose
    # tab has since been closed made every dashboard opened afterwards claim the
    # robot was running.
    replay = LATEST_STATE.get("status") if RELAY_CLIENTS else None
    RELAY_CLIENTS.add(websocket)
    print(f"[Relay] Client connected. Total clients: {len(RELAY_CLIENTS)}")

    if replay:
        try:
            await websocket.send_text(replay)
        except Exception:
            pass

    try:
        while True:
            data = await websocket.receive_text()

            try:
                parsed = json.loads(data)
                if parsed.get("type") == "status":
                    LATEST_STATE["status"] = data
            except Exception:
                pass

            for client in list(RELAY_CLIENTS):
                if client != websocket:
                    try:
                        await client.send_text(data)
                    except Exception:
                        RELAY_CLIENTS.discard(client)
    except Exception as e:
        print(f"[Relay] Client disconnected: {e}")
    finally:
        RELAY_CLIENTS.discard(websocket)
        # Last one out clears the cache, so the next session starts from a blank
        # slate rather than inheriting a dead robot's last known state.
        if not RELAY_CLIENTS:
            LATEST_STATE.pop("status", None)
            print("[Relay] No clients left — cleared cached status")

# =====================================================================
# Static serving — three windows, one server:
#   /         and /face  → the robot's face device (the display)
#   /control             → the operator dashboard
#   /sim      and /simulation → the 3D humanoid simulation
# =====================================================================
DIST_DIR = os.path.join(ROOT_DIR, "dist")
SERVE_DIR = DIST_DIR if os.path.exists(os.path.join(DIST_DIR, "face.html")) else ROOT_DIR
BUILT = SERVE_DIR == DIST_DIR

PAGES = {
    "face": "face.html",
    "control": "control.html",
    "simulation": "simulation.html",
    "robot": "robot.html",
}


def read_page(filename: str):
    path = os.path.join(SERVE_DIR, filename)
    if not os.path.exists(path):
        hint = "run `npm run build` in frontend/" if BUILT else "file is missing from frontend/"
        return HTMLResponse(
            f"<h1>{filename} not found</h1><p>Looked in {SERVE_DIR}. Hint: {hint}.</p>",
            status_code=404,
        )
    with open(path, "r", encoding="utf-8") as f:
        return HTMLResponse(f.read())


if BUILT:
    print("[Server] Serving frontend from built 'dist/' directory")
else:
    print("[Server] 'dist/' not found — serving source files directly (development fallback)")


@app.get("/", response_class=HTMLResponse)
async def serve_index():
    # The combined display + simulation page is the one to open by default; the
    # standalone /face is still there for the robot's own screen.
    return read_page(PAGES["robot"])


@app.get("/robot", response_class=HTMLResponse)
async def serve_robot():
    return read_page(PAGES["robot"])


@app.get("/face", response_class=HTMLResponse)
async def serve_face():
    return read_page(PAGES["face"])


@app.get("/control", response_class=HTMLResponse)
async def serve_control():
    return read_page(PAGES["control"])


# Both spellings: /sim is what the dashboard links to, /simulation matches the
# built filename people reach for by hand.
@app.get("/sim", response_class=HTMLResponse)
@app.get("/simulation", response_class=HTMLResponse)
async def serve_simulation():
    return read_page(PAGES["simulation"])


if BUILT:
    app.mount("/assets", StaticFiles(directory=os.path.join(DIST_DIR, "assets")), name="assets")
    app.mount("/models", StaticFiles(directory=os.path.join(DIST_DIR, "models")), name="models")
else:
    app.mount("/src", StaticFiles(directory=os.path.join(ROOT_DIR, "src")), name="src")
    app.mount("/css", StaticFiles(directory=os.path.join(ROOT_DIR, "css")), name="css")
    app.mount("/public", StaticFiles(directory=os.path.join(ROOT_DIR, "public")), name="public")
    app.mount("/models", StaticFiles(directory=os.path.join(ROOT_DIR, "public", "models")), name="models")


if __name__ == "__main__":
    import uvicorn
    # Use environment port or default to 8080
    port = int(ENV_VARS.get("PORT") or os.environ.get("PORT") or 8080)

    # reload=True is deliberately NOT the default. uvicorn's reloader spawns the
    # worker through multiprocessing, and on Windows multiprocessing launches it
    # with sys._base_executable — the system interpreter, not this virtualenv's.
    # The child then binds :8080 without being able to import aiohttp or fastapi,
    # so the port looks taken while nothing ever answers a request. start.bat is
    # a launcher, not a dev loop, so it wants the plain single-process server.
    #
    # Set RELOAD=1 (env or .env) if you do want auto-reload while editing; run it
    # from an activated venv so the interpreter it re-spawns is the right one.
    reload = str(ENV_VARS.get("RELOAD") or os.environ.get("RELOAD") or "").strip().lower() \
        in ("1", "true", "yes", "on")

    print(f"[Server] Starting server on http://localhost:{port}"
          f"{' (auto-reload)' if reload else ''}")
    # An import string is required for reload; the app object is fine otherwise
    # and avoids depending on this file being importable as top-level `main`.
    uvicorn.run("main:app" if reload else app, host="0.0.0.0", port=port, reload=reload)
