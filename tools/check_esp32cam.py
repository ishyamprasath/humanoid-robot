#!/usr/bin/env python3
"""Find out what an ESP32-CAM is actually serving, and whether it is reachable.

    python tools/check_esp32cam.py                 # uses ESP32_CAM_HOST from .env
    python tools/check_esp32cam.py 192.168.137.13

Reports, in order: TCP reachability, what the root page advertises, which stream
and snapshot URLs really work, and the frame rate over a short sample.

The failure worth naming: the ESP32's web server keeps a connection open for the
whole duration of an MJPEG stream, so while any browser tab is watching the
camera's own page, everything else — this script, the robot backend, a ROS 2
node — gets a refused connection on a camera that is otherwise perfectly fine.
If every port reads "closed" but the camera pings, close that tab first.
"""

import os
import re
import socket
import sys
import time
import urllib.error
import urllib.request
from urllib.parse import urljoin, urlparse

SOI = b"\xff\xd8"
EOI = b"\xff\xd9"

STREAM_CANDIDATES = (":81/stream", "/stream", ":81/", "/mjpeg/1", "/video")
SNAPSHOT_CANDIDATES = ("/capture", "/jpg", "/snapshot", "/still", "/photo.jpg")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def env_host():
    path = os.path.join(ROOT, ".env")
    if not os.path.exists(path):
        return ""
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line.startswith("ESP32_CAM_HOST="):
                return line.split("=", 1)[1].strip()
    return ""


def base_url(host):
    host = host.strip().rstrip("/")
    if not host.startswith(("http://", "https://")):
        host = "http://" + host
    p = urlparse(host)
    return f"{p.scheme}://{p.netloc}"


def candidate(base, suffix):
    if suffix.startswith(":"):
        p = urlparse(base)
        port, _, path = suffix[1:].partition("/")
        return f"{p.scheme}://{p.hostname}:{port}/{path}"
    return urljoin(base + "/", suffix.lstrip("/"))


def tcp_open(host, port, timeout=3.0):
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def fetch(url, timeout=6.0, limit=65536):
    req = urllib.request.Request(url, headers={"User-Agent": "check_esp32cam"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.status, dict(r.headers), r.read(limit)


def sample_stream(url, seconds=4.0):
    """Count complete JPEGs on the stream for a few seconds."""
    req = urllib.request.Request(url, headers={"User-Agent": "check_esp32cam"})
    frames = 0
    sizes = []
    buf = bytearray()
    deadline = time.monotonic() + seconds
    with urllib.request.urlopen(req, timeout=8) as r:
        while time.monotonic() < deadline:
            chunk = r.read(4096)
            if not chunk:
                break
            buf.extend(chunk)
            while True:
                s = buf.find(SOI)
                if s < 0:
                    break
                e = buf.find(EOI, s + 2)
                if e < 0:
                    break
                sizes.append(e + 2 - s)
                del buf[:e + 2]
                frames += 1
    return frames, sizes


def main():
    host_arg = sys.argv[1] if len(sys.argv) > 1 else env_host()
    if not host_arg:
        print("no host given and ESP32_CAM_HOST is not set in .env")
        return 2

    base = base_url(host_arg)
    parsed = urlparse(base)
    hostname = parsed.hostname
    # netloc keeps an explicit port, and that is what belongs in .env — a bare
    # host would send the backend to port 80 instead.
    netloc = parsed.netloc
    print(f"camera: {base}\n")

    print("-- reachability --")
    any_open = False
    ports = [80, 81, 8080]
    if parsed.port and parsed.port not in ports:
        ports.insert(0, parsed.port)
    for port in ports:
        ok = tcp_open(hostname, port)
        any_open = any_open or ok
        print(f"  tcp {hostname}:{port:<5} {'open' if ok else 'closed'}")
    if not any_open:
        print("\n  Nothing accepting connections. If the camera pings but every port is")
        print("  closed, something already holds its single streaming slot — close any")
        print("  browser tab showing the camera's page and run this again.")

    print("\n-- root page --")
    try:
        status, headers, body = fetch(base + "/")
        text = body.decode("utf-8", "ignore")
        print(f"  HTTP {status}, {headers.get('Content-Type', '?')}, {len(body)} bytes")
        for m in re.findall(r"<img[^>]+src=[\"']?([^\"'> ]+)", text, re.I):
            print(f"  <img src>  {urljoin(base + '/', m)}")
        for href, label in re.findall(r"<a[^>]+href=[\"']?([^\"'> ]+)[\"']?[^>]*>(.*?)</a>", text, re.I | re.S):
            print(f"  <a href>   {urljoin(base + '/', href)}   ({label.strip()[:40]})")
    except Exception as e:
        print(f"  unreachable — {type(e).__name__}: {e}")

    print("\n-- stream endpoints --")
    working_stream = None
    for suffix in STREAM_CANDIDATES:
        url = candidate(base, suffix)
        try:
            status, headers, body = fetch(url, timeout=5, limit=4096)
            ctype = headers.get("Content-Type", "")
            hit = SOI in body or "multipart" in ctype.lower()
            print(f"  {url:<45} HTTP {status}  {ctype[:40]:<40} {'JPEG DATA' if hit else '-'}")
            if hit and not working_stream:
                working_stream = url
        except Exception as e:
            print(f"  {url:<45} {type(e).__name__}")

    print("\n-- snapshot endpoints --")
    for suffix in SNAPSHOT_CANDIDATES:
        url = candidate(base, suffix)
        try:
            status, headers, body = fetch(url, timeout=5)
            ok = body.startswith(SOI)
            print(f"  {url:<45} HTTP {status}  {len(body)} bytes  {'JPEG' if ok else '-'}")
        except Exception as e:
            print(f"  {url:<45} {type(e).__name__}")

    if working_stream:
        print(f"\n-- sampling {working_stream} for 4s --")
        try:
            frames, sizes = sample_stream(working_stream)
            avg = sum(sizes) // len(sizes) if sizes else 0
            print(f"  {frames} frames · {frames / 4.0:.1f} fps · {avg} bytes/frame avg")
            print("\n  Put this in .env:")
            print(f"    ESP32_CAM_HOST={netloc}")
            if working_stream != candidate(base, STREAM_CANDIDATES[0]):
                print(f"    ESP32_CAM_STREAM_URL={working_stream}")
        except Exception as e:
            print(f"  sampling failed — {type(e).__name__}: {e}")
        return 0

    print("\n  No working stream endpoint found.")
    return 1


if __name__ == "__main__":
    sys.exit(main())
