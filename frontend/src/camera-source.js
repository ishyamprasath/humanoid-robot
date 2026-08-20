// ============================================================
// Camera source — where the robot's eyes actually are.
//
// The eyes are an ESP32-CAM on the robot, not the webcam on the laptop running
// this page. But everything downstream of here — face recognition, the tracking
// overlay, the WebRTC feed to the dashboard — is written against a MediaStream,
// and an MJPEG feed is not one.
//
// So the MJPEG stream is painted into a canvas and `captureStream()` turns that
// canvas back into a real MediaStream. Downstream code never learns the
// difference, which is why wiring the ESP32 in touched no other module.
//
//   /api/camera/stream ──▶ <img> ──▶ <canvas> ──▶ captureStream() ──▶ MediaStream
//
// The feed is proxied through our own backend rather than read from the camera
// directly, for two reasons: the ESP32 only serves one streaming client at a
// time (the ROS 2 node wants it too), and a cross-origin frame would taint the
// canvas and make the face engine's getImageData throw.
// ============================================================

import { CAMERA_SOURCE, CAMERA_FPS, CAMERA_FIRST_FRAME_TIMEOUT_MS } from "./config.js";

const STREAM_URL = "/api/camera/stream";
const CONFIG_URL = "/api/camera/config";

/** Is an ESP32-CAM configured on the backend? Cheap — never touches the camera. */
async function esp32Configured() {
  try {
    const r = await fetch(CONFIG_URL, { cache: "no-store" });
    if (!r.ok) return null;
    const cfg = await r.json();
    return cfg.configured ? cfg : null;
  } catch {
    return null;
  }
}

/**
 * Open the ESP32 feed and wrap it in a MediaStream.
 * Resolves only once a real frame has been decoded, so a camera that is
 * powered off fails here instead of handing back a stream of black frames.
 */
function openEsp32Stream() {
  return new Promise((resolve, reject) => {
    const img = new Image();
    // Same-origin via the proxy, but say so explicitly: if anyone later points
    // this straight at the camera, the canvas must still be readable.
    img.crossOrigin = "anonymous";

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: false });

    let stopped = false;
    let rafId = null;
    let keepAlive = null;
    let settled = false;
    let framesDrawn = 0;

    const stop = () => {
      stopped = true;
      if (rafId) cancelAnimationFrame(rafId);
      if (keepAlive) clearInterval(keepAlive);
      // Point the <img> at nothing so the browser tears the HTTP connection
      // down — otherwise the backend keeps a subscriber alive for a dead page.
      img.src = "";
    };

    const draw = () => {
      if (stopped) return;
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      if (w && h) {
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        ctx.drawImage(img, 0, 0, w, h);
        framesDrawn++;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          // captureStream needs a painted canvas, hence resolving from inside
          // the first successful draw rather than on the img's load event.
          const stream = canvas.captureStream(CAMERA_FPS);
          resolve({ stream, stop, canvas, get frames() { return framesDrawn; } });
        }
      }
    };

    const loop = () => {
      draw();
      if (!stopped) rafId = requestAnimationFrame(loop);
    };

    // rAF stops entirely in a hidden tab. The robot's display is normally a
    // kiosk window, but a minimised operator window should still feed the face
    // engine something, so a slow timer keeps drawing when rAF is parked.
    keepAlive = setInterval(() => { if (document.hidden) draw(); }, 200);

    const timer = setTimeout(() => {
      if (settled) return;
      stop();
      reject(new Error("no frame from ESP32-CAM"));
    }, CAMERA_FIRST_FRAME_TIMEOUT_MS);

    img.onerror = () => {
      if (settled) {
        // Mid-stream drop: the backend ends the response after a silent camera,
        // so re-open with a cache-buster. The MediaStream survives — consumers
        // just see the last frame held until the feed comes back.
        if (!stopped) setTimeout(() => { if (!stopped) img.src = `${STREAM_URL}?r=${Date.now()}`; }, 1500);
        return;
      }
      clearTimeout(timer);
      stop();
      reject(new Error("ESP32-CAM stream failed to open"));
    };

    img.src = `${STREAM_URL}?r=${Date.now()}`;
    loop();
  });
}

async function openWebcam() {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
  });
  return { stream, stop: () => stream.getTracks().forEach((t) => t.stop()) };
}

/**
 * Acquire the robot's eyes.
 *
 * @returns {Promise<{stream: MediaStream, source: "esp32"|"webcam", label: string, stop: () => void}>}
 * @throws if no source is available at all.
 */
export async function openCamera(onNote = () => {}) {
  const wantEsp = CAMERA_SOURCE === "esp32" || CAMERA_SOURCE === "auto";

  if (wantEsp) {
    const cfg = await esp32Configured();
    if (cfg) {
      try {
        const { stream, stop } = await openEsp32Stream();
        return { stream, stop, source: "esp32", label: `ESP32-CAM @ ${cfg.host.replace(/^https?:\/\//, "")}` };
      } catch (e) {
        onNote(`ESP32-CAM unreachable (${e.message})`);
        // Falling through to the webcam is only correct in "auto". In "esp32"
        // the operator asked for the robot's eyes specifically, and quietly
        // substituting the laptop webcam would make the robot describe the room
        // it is sitting in front of instead of the one it is looking at.
        if (CAMERA_SOURCE === "esp32") throw e;
      }
    } else {
      onNote("ESP32_CAM_HOST not configured on the backend");
      if (CAMERA_SOURCE === "esp32") throw new Error("ESP32_CAM_HOST not configured");
    }
  }

  const { stream, stop } = await openWebcam();
  return { stream, stop, source: "webcam", label: "laptop webcam" };
}
