#!/usr/bin/env python3
"""ESP32-CAM ingest hub — one upstream connection, many downstream clients.

The ESP32-CAM's HTTP server is single-threaded and holds a connection open for
the whole duration of an MJPEG stream. In practice that means *one* viewer: open
the camera's own page in a browser tab and every other client — a second tab, the
robot's display, a ROS 2 node — gets a refused connection until that tab closes.

The robot needs the feed in at least two places at once (the browser that acts as
the head, and the `esp32_cam` ROS 2 node), so this module makes the backend the
single upstream consumer and fans the decoded frames out to any number of local
subscribers.

    ESP32-CAM ──one TCP stream──▶ Esp32Cam ──▶ /api/camera/stream  (browser head)
                                          ├──▶ /api/camera/stream  (ROS 2 node)
                                          └──▶ /api/camera/snapshot (stills)

Serving through the backend also makes the feed same-origin for the browser,
which matters more than it looks: the display draws the video into a canvas for
face recognition, and a cross-origin frame would taint that canvas and make
`getImageData` throw.

Endpoint discovery
------------------
Sketches disagree about where the stream lives (`:81/stream` on the official
CameraWebServer, `/stream` on port 80 for most minimal sketches, `/mjpeg/1` on
others). Rather than hard-coding one, the hub fetches the camera's root page and
reads the `<img>` source and the still-image link straight out of it, falling
back to a candidate list when the page can't be parsed.

Frames are split on JPEG SOI/EOI markers rather than on the multipart boundary,
because the boundary string is exactly the part that varies between sketches
while the markers never do.
"""

import asyncio
import re
import time
from typing import Optional
from urllib.parse import urljoin, urlparse

import aiohttp

# JPEG start/end-of-image markers. Every frame on the wire begins FF D8 and ends
# FF D9, whatever multipart wrapper the sketch chose to put around it.
SOI = b"\xff\xd8"
EOI = b"\xff\xd9"

# Tried in order when the root page can't be parsed for the real URLs.
STREAM_CANDIDATES = (":81/stream", "/stream", ":81/", "/mjpeg/1", "/video")
SNAPSHOT_CANDIDATES = ("/capture", "/jpg", "/snapshot", "/still", "/photo.jpg")

# A frame this old is stale — a snapshot request refetches rather than serving it.
FRAME_FRESH_S = 2.0
# Keep the upstream connection alive this long after the last subscriber leaves,
# so a page reload doesn't pay the full reconnect + camera warm-up cost.
IDLE_LINGER_S = 20.0
# Reconnect backoff bounds after an upstream failure.
RECONNECT_MIN_S = 1.0
RECONNECT_MAX_S = 10.0

BOUNDARY = "robotframe"


def _normalize_host(host: str) -> str:
    """Accept `192.168.137.13`, `http://192.168.137.13`, or a full URL."""
    host = (host or "").strip().rstrip("/")
    if not host:
        return ""
    if not host.startswith(("http://", "https://")):
        host = "http://" + host
    parsed = urlparse(host)
    return f"{parsed.scheme}://{parsed.netloc}"


def _candidate_url(base: str, suffix: str) -> str:
    """`:81/stream` means "same host, port 81"; `/stream` means "same origin"."""
    if suffix.startswith(":"):
        parsed = urlparse(base)
        port, _, path = suffix[1:].partition("/")
        return f"{parsed.scheme}://{parsed.hostname}:{port}/{path}"
    return urljoin(base + "/", suffix.lstrip("/"))


class Esp32Cam:
    """Single upstream MJPEG reader with local fan-out.

    The reader task runs only while someone is watching. `subscribe()` hands out
    a queue of JPEG frames; the last unsubscribe starts an idle timer that closes
    the upstream connection, which also hands the camera back to anyone who wants
    to open its own web page.
    """

    def __init__(self, host: str, stream_url: str = "", snapshot_url: str = ""):
        self.host = _normalize_host(host)
        self._configured_stream = stream_url.strip()
        self._configured_snapshot = snapshot_url.strip()

        self.stream_url: Optional[str] = self._configured_stream or None
        self.snapshot_url: Optional[str] = self._configured_snapshot or None

        self.latest_frame: Optional[bytes] = None
        self.latest_at: float = 0.0
        self.frames_seen: int = 0
        self.last_error: Optional[str] = None
        self.connected: bool = False

        self._subscribers: set[asyncio.Queue] = set()
        self._reader: Optional[asyncio.Task] = None
        self._idle_task: Optional[asyncio.Task] = None
        self._lock = asyncio.Lock()

    # ------------------------------------------------------------------
    # discovery
    # ------------------------------------------------------------------
    async def discover(self, session: aiohttp.ClientSession, force: bool = False) -> None:
        """Find the stream and snapshot URLs, preferring what the camera itself says."""
        if not force and self.stream_url and self.snapshot_url:
            return
        if not self.host:
            return

        html = ""
        try:
            async with session.get(self.host + "/", timeout=aiohttp.ClientTimeout(total=6)) as resp:
                if resp.status == 200:
                    html = await resp.text(errors="ignore")
        except Exception:
            # The root page being unreachable is not fatal — a camera already
            # streaming to someone else refuses new connections, and the
            # candidate list still gives us something to try.
            pass

        if html:
            if not self._configured_stream:
                img = re.search(r"<img[^>]+src=[\"']?([^\"'> ]+)", html, re.I)
                if img and not img.group(1).startswith("data:"):
                    self.stream_url = urljoin(self.host + "/", img.group(1))
            if not self._configured_snapshot:
                # The "Still image" link on the sketch's own page.
                for href, text in re.findall(r"<a[^>]+href=[\"']?([^\"'> ]+)[\"']?[^>]*>(.*?)</a>", html, re.I | re.S):
                    if re.search(r"still|capture|snapshot|photo", href + " " + text, re.I):
                        self.snapshot_url = urljoin(self.host + "/", href)
                        break

        if not self.stream_url:
            self.stream_url = _candidate_url(self.host, STREAM_CANDIDATES[0])
        if not self.snapshot_url:
            self.snapshot_url = _candidate_url(self.host, SNAPSHOT_CANDIDATES[0])

    async def relocate(self, session: aiohttp.ClientSession) -> bool:
        """Hunt for the camera on the local subnet after its address changed.

        The ESP32 takes a DHCP lease from the Windows hotspot and does not keep
        the same one across reboots -- this host has already been .13, .59 and
        .190. Every one of those changes looked like "the camera is broken"
        from the dashboard, so rather than making someone re-read the ARP table
        and edit .env again, find it.

        Only the hotspot's own /24 is swept, and only for a root page that
        looks like the camera sketch, so this cannot wander onto anything else
        on the network.
        """
        base = re.match(r"https?://(\d+)\.(\d+)\.(\d+)\.(\d+)", self.host or "")
        if not base:
            return False
        prefix = ".".join(base.group(1, 2, 3))

        async def looks_like_camera(ip: str) -> bool:
            url = f"http://{ip}"
            try:
                async with session.get(url + "/", timeout=aiohttp.ClientTimeout(total=1.5)) as resp:
                    if resp.status != 200:
                        return False
                    html = (await resp.text(errors="ignore")).lower()
                    # The sketch's page links its own stream and still image.
                    return "stream" in html or "capture" in html
            except Exception:
                return False

        candidates = [f"{prefix}.{i}" for i in range(2, 255)]
        sem = asyncio.Semaphore(64)

        async def check(ip):
            async with sem:
                return ip if await looks_like_camera(ip) else None

        for coro in asyncio.as_completed([check(ip) for ip in candidates]):
            found = await coro
            if not found:
                continue
            new_host = f"http://{found}"
            if new_host == self.host:
                return False
            print(f"[Camera] moved: {self.host} -> {new_host} (found by subnet scan)")
            self.host = new_host
            # Both URLs are re-derived even when .env pinned them, because a
            # pinned URL carries the address we just proved wrong. .env still
            # decides the *paths*; discover() re-reads them from the new host.
            self.stream_url = None
            self.snapshot_url = None
            await self.discover(session, force=True)
            self.last_error = None
            return True
        return False

    async def _probe_stream_url(self, session: aiohttp.ClientSession) -> Optional[str]:
        """Return the first candidate that actually yields JPEG bytes.

        Called only after the discovered URL has failed, so it is allowed to be
        slow — three failing candidates at 4s each still beats a feed that is
        silently dead because the sketch used a different path.
        """
        tried = []
        if self.stream_url:
            tried.append(self.stream_url)
        tried += [_candidate_url(self.host, s) for s in STREAM_CANDIDATES]

        seen = set()
        for url in tried:
            if url in seen:
                continue
            seen.add(url)
            try:
                async with session.get(url, timeout=aiohttp.ClientTimeout(sock_connect=4, sock_read=6)) as resp:
                    if resp.status != 200:
                        continue
                    chunk = await resp.content.read(2048)
                    if SOI in chunk or "multipart" in resp.headers.get("Content-Type", "").lower():
                        return url
            except Exception:
                continue
        return None

    # ------------------------------------------------------------------
    # subscription
    # ------------------------------------------------------------------
    def subscribe(self) -> asyncio.Queue:
        """A queue of JPEG frames. Depth 1: a slow client drops frames rather
        than backing pressure up into the shared reader and stalling everyone."""
        q: asyncio.Queue = asyncio.Queue(maxsize=1)
        self._subscribers.add(q)
        self._ensure_reader()
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        self._subscribers.discard(q)
        if not self._subscribers:
            self._start_idle_timer()

    def _ensure_reader(self) -> None:
        if self._idle_task and not self._idle_task.done():
            self._idle_task.cancel()
            self._idle_task = None
        if self._reader is None or self._reader.done():
            self._reader = asyncio.create_task(self._read_loop())

    def _start_idle_timer(self) -> None:
        if self._idle_task and not self._idle_task.done():
            return

        async def _linger():
            try:
                await asyncio.sleep(IDLE_LINGER_S)
            except asyncio.CancelledError:
                return
            if not self._subscribers:
                await self.stop()

        self._idle_task = asyncio.create_task(_linger())

    async def stop(self) -> None:
        if self._reader and not self._reader.done():
            self._reader.cancel()
            try:
                await self._reader
            except (asyncio.CancelledError, Exception):
                pass
        self._reader = None
        self.connected = False

    # ------------------------------------------------------------------
    # upstream reader
    # ------------------------------------------------------------------
    async def _read_loop(self) -> None:
        backoff = RECONNECT_MIN_S
        # One relocation sweep per read loop; reset once frames flow again.
        relocated = False
        timeout = aiohttp.ClientTimeout(total=None, sock_connect=6, sock_read=15)

        async with aiohttp.ClientSession() as session:
            while self._subscribers:
                try:
                    await self.discover(session)
                    url = self.stream_url
                    ok = await self._pump(session, url)
                    if not ok:
                        # That URL never produced a frame — the sketch probably
                        # serves the stream somewhere else. Re-probe once.
                        found = await self._probe_stream_url(session)
                        if found and found != url:
                            self.stream_url = found
                            ok = await self._pump(session, found)

                    if not ok and not relocated:
                        # No path on this host works. Before settling into a
                        # reconnect loop against an address nobody is answering,
                        # check whether the camera simply took a new DHCP lease.
                        # Once per read-loop only: it is a subnet sweep, not
                        # something to run on every backoff tick.
                        relocated = True
                        if await self.relocate(session):
                            ok = await self._pump(session, self.stream_url)

                    backoff = RECONNECT_MIN_S
                except asyncio.CancelledError:
                    raise
                except Exception as e:
                    self.last_error = f"{type(e).__name__}: {e}"
                finally:
                    if self.frames_seen:
                        relocated = False   # it worked once; allow a fresh hunt
                    self.connected = False

                if not self._subscribers:
                    break
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, RECONNECT_MAX_S)

    async def _pump(self, session: aiohttp.ClientSession, url: str) -> bool:
        """Read one MJPEG connection to exhaustion. True if any frame arrived."""
        got_frame = False
        buf = bytearray()

        async with session.get(url) as resp:
            if resp.status != 200:
                self.last_error = f"HTTP {resp.status} from {url}"
                return False
            self.connected = True
            self.last_error = None

            async for chunk in resp.content.iter_chunked(4096):
                if not self._subscribers:
                    break
                buf.extend(chunk)

                # Pull out every complete JPEG sitting in the buffer.
                while True:
                    start = buf.find(SOI)
                    if start < 0:
                        # No frame started yet; don't let junk accumulate forever.
                        if len(buf) > 1 << 20:
                            del buf[:-2]
                        break
                    end = buf.find(EOI, start + 2)
                    if end < 0:
                        # Partial frame — drop anything before it and wait.
                        if start:
                            del buf[:start]
                        break
                    frame = bytes(buf[start:end + 2])
                    del buf[:end + 2]
                    got_frame = True
                    self._publish(frame)

        return got_frame

    def _publish(self, frame: bytes) -> None:
        self.latest_frame = frame
        self.latest_at = time.time()
        self.frames_seen += 1
        for q in list(self._subscribers):
            if q.full():
                # Drop the frame this client hasn't picked up yet: for a live
                # feed the newest frame is the only one worth having.
                try:
                    q.get_nowait()
                except asyncio.QueueEmpty:
                    pass
            try:
                q.put_nowait(frame)
            except asyncio.QueueFull:
                pass

    # ------------------------------------------------------------------
    # public reads
    # ------------------------------------------------------------------
    async def snapshot(self, timeout_s: float = 6.0) -> Optional[bytes]:
        """A single JPEG. Prefers the live stream (already open, no extra load on
        the camera) and only falls back to the still endpoint when nothing is
        streaming."""
        if self.latest_frame and (time.time() - self.latest_at) < FRAME_FRESH_S:
            return self.latest_frame

        if self._subscribers or (self._reader and not self._reader.done()):
            q = self.subscribe()
            try:
                return await asyncio.wait_for(q.get(), timeout=timeout_s)
            except asyncio.TimeoutError:
                pass
            finally:
                self.unsubscribe(q)

        async with aiohttp.ClientSession() as session:
            await self.discover(session)
            urls = [self.snapshot_url] + [_candidate_url(self.host, s) for s in SNAPSHOT_CANDIDATES]
            seen = set()
            for url in urls:
                if not url or url in seen:
                    continue
                seen.add(url)
                try:
                    async with session.get(url, timeout=aiohttp.ClientTimeout(total=timeout_s)) as resp:
                        if resp.status != 200:
                            continue
                        data = await resp.read()
                        if data.startswith(SOI):
                            self.snapshot_url = url
                            self.latest_frame = data
                            self.latest_at = time.time()
                            return data
                except Exception:
                    continue

        # Nothing static worked — spin the stream up and take one frame off it.
        q = self.subscribe()
        try:
            return await asyncio.wait_for(q.get(), timeout=timeout_s)
        except asyncio.TimeoutError:
            return None
        finally:
            self.unsubscribe(q)

    async def mjpeg(self):
        """Async generator of a multipart/x-mixed-replace body for one client."""
        q = self.subscribe()
        try:
            while True:
                try:
                    frame = await asyncio.wait_for(q.get(), timeout=20.0)
                except asyncio.TimeoutError:
                    # Twenty seconds without a frame means the camera is gone.
                    # Ending the response lets the browser's <img> retry cleanly.
                    break
                yield (
                    b"--" + BOUNDARY.encode() + b"\r\n"
                    b"Content-Type: image/jpeg\r\n"
                    b"Content-Length: " + str(len(frame)).encode() + b"\r\n\r\n"
                    + frame + b"\r\n"
                )
        except asyncio.CancelledError:
            pass
        finally:
            self.unsubscribe(q)

    def status(self) -> dict:
        age = (time.time() - self.latest_at) if self.latest_at else None
        return {
            "host": self.host,
            "streamUrl": self.stream_url,
            "snapshotUrl": self.snapshot_url,
            "connected": self.connected,
            "framesSeen": self.frames_seen,
            "lastFrameAgeS": round(age, 2) if age is not None else None,
            "live": bool(age is not None and age < FRAME_FRESH_S),
            "subscribers": len(self._subscribers),
            "lastError": self.last_error,
            # What the browser and the ROS 2 node should actually open. Both go
            # through this hub rather than at the camera directly, because the
            # camera can only ever serve one of them.
            "proxyStream": "/api/camera/stream",
            "proxySnapshot": "/api/camera/snapshot",
        }
