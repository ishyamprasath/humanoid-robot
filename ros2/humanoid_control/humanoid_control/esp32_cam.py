#!/usr/bin/env python3
"""ESP32-CAM driver — the robot's eyes on a ROS 2 topic.

Reads the MJPEG feed and republishes it as standard camera topics, so anything
downstream (rviz, an object detector, a recorder) sees an ordinary ROS camera
rather than an HTTP stream.

Point this at the backend proxy, not at the camera
--------------------------------------------------
The default URL is `http://<laptop>:8080/api/camera/stream` — the robot backend's
fan-out proxy — rather than the ESP32 itself. The camera's web server holds one
connection for the whole duration of a stream, so whichever client connects
first locks every other one out. The browser that acts as the robot's head needs
that feed too, and the proxy is what lets both have it. Pointing `url` straight
at `http://192.168.137.13:81/stream` works, but only if nothing else is looking.

Frames are split on JPEG SOI/EOI markers instead of the multipart boundary,
because the boundary string differs between camera sketches and the markers
never do.

Interface
---------
publishes  ~/image_raw/compressed   sensor_msgs/CompressedImage   always
publishes  ~/image_raw              sensor_msgs/Image             if OpenCV is present
publishes  ~/camera_info            sensor_msgs/CameraInfo

Run
---
    ros2 run humanoid_control esp32_cam --ros-args -p url:=http://192.168.137.1:8080/api/camera/stream
    ros2 run humanoid_control esp32_cam --ros-args -p url:=http://192.168.137.13:81/stream

OpenCV is optional: without it the node still publishes CompressedImage, which
is the topic you want over Wi-Fi anyway — decoding to raw and shipping ~900 kB
per frame across the same link the JPEGs arrived on wastes the bandwidth the
compression just saved.
"""

import threading
import time
import urllib.error
import urllib.request

import rclpy
from rclpy.node import Node
from sensor_msgs.msg import CameraInfo, CompressedImage, Image

try:
    import cv2
    import numpy as np
except ImportError:  # pragma: no cover - optional dependency
    cv2 = None
    np = None

SOI = b"\xff\xd8"
EOI = b"\xff\xd9"

DEFAULT_URL = "http://192.168.137.1:8080/api/camera/stream"


class Esp32CamNode(Node):
    def __init__(self):
        super().__init__("esp32_cam")

        self.declare_parameter("url", DEFAULT_URL)
        self.declare_parameter("frame_id", "camera_link")
        # Off by default: see the module docstring on why raw over Wi-Fi is a
        # poor trade. Turn it on when a consumer genuinely needs raw pixels.
        self.declare_parameter("publish_raw", False)
        self.declare_parameter("reconnect_delay_s", 2.0)
        self.declare_parameter("connect_timeout_s", 8.0)
        # 0 = publish every frame the camera sends.
        self.declare_parameter("max_fps", 0.0)

        self._url = self.get_parameter("url").value
        self._frame_id = self.get_parameter("frame_id").value
        self._publish_raw = bool(self.get_parameter("publish_raw").value)
        self._reconnect_delay = float(self.get_parameter("reconnect_delay_s").value)
        self._connect_timeout = float(self.get_parameter("connect_timeout_s").value)
        max_fps = float(self.get_parameter("max_fps").value)
        self._min_interval = (1.0 / max_fps) if max_fps > 0 else 0.0

        self._compressed_pub = self.create_publisher(CompressedImage, "~/image_raw/compressed", 5)
        self._info_pub = self.create_publisher(CameraInfo, "~/camera_info", 5)
        self._raw_pub = None
        if self._publish_raw:
            if cv2 is None:
                self.get_logger().warn(
                    "publish_raw is set but OpenCV is not installed — publishing compressed only"
                )
                self._publish_raw = False
            else:
                self._raw_pub = self.create_publisher(Image, "~/image_raw", 5)

        self._frames = 0
        self._last_publish = 0.0
        self._last_report = time.monotonic()
        self._width = 0
        self._height = 0
        self._running = True

        self.create_timer(5.0, self._report)

        self._thread = threading.Thread(target=self._read_loop, daemon=True)
        self._thread.start()

        self.get_logger().info(
            f"esp32_cam ready · url={self._url} · "
            f"{'compressed + raw' if self._publish_raw else 'compressed only'}"
        )

    # ------------------------------------------------------------------
    def _read_loop(self):
        while self._running and rclpy.ok():
            try:
                self._pump()
            except (urllib.error.URLError, OSError, ValueError) as e:
                self.get_logger().warn(f"camera stream lost ({type(e).__name__}: {e}) — retrying")
            except Exception as e:  # pragma: no cover - defensive
                self.get_logger().error(f"camera reader error: {type(e).__name__}: {e}")
            if self._running and rclpy.ok():
                time.sleep(self._reconnect_delay)

    def _pump(self):
        req = urllib.request.Request(self._url, headers={"User-Agent": "humanoid_control/esp32_cam"})
        with urllib.request.urlopen(req, timeout=self._connect_timeout) as resp:
            self.get_logger().info(f"streaming from {self._url}")
            buf = bytearray()
            while self._running and rclpy.ok():
                chunk = resp.read(4096)
                if not chunk:
                    raise ValueError("stream ended")
                buf.extend(chunk)

                while True:
                    start = buf.find(SOI)
                    if start < 0:
                        # Nothing usable yet. Cap the buffer so a non-JPEG
                        # response can't grow it without bound.
                        if len(buf) > (1 << 20):
                            del buf[:-2]
                        break
                    end = buf.find(EOI, start + 2)
                    if end < 0:
                        if start:
                            del buf[:start]
                        break
                    frame = bytes(buf[start:end + 2])
                    del buf[:end + 2]
                    self._publish(frame)

    def _publish(self, jpeg: bytes):
        now = time.monotonic()
        if self._min_interval and (now - self._last_publish) < self._min_interval:
            return
        self._last_publish = now
        self._frames += 1

        stamp = self.get_clock().now().to_msg()

        msg = CompressedImage()
        msg.header.stamp = stamp
        msg.header.frame_id = self._frame_id
        msg.format = "jpeg"
        msg.data = jpeg
        self._compressed_pub.publish(msg)

        if self._publish_raw and cv2 is not None:
            array = cv2.imdecode(np.frombuffer(jpeg, dtype=np.uint8), cv2.IMREAD_COLOR)
            if array is not None:
                self._height, self._width = array.shape[:2]
                raw = Image()
                raw.header.stamp = stamp
                raw.header.frame_id = self._frame_id
                raw.height, raw.width = self._height, self._width
                raw.encoding = "bgr8"
                raw.is_bigendian = 0
                raw.step = self._width * 3
                raw.data = array.tobytes()
                self._raw_pub.publish(raw)
        elif not self._width:
            # Dimensions come free out of the JPEG SOF marker, and CameraInfo
            # needs them even when nothing is decoding the image.
            self._width, self._height = _jpeg_size(jpeg)

        info = CameraInfo()
        info.header.stamp = stamp
        info.header.frame_id = self._frame_id
        info.width = self._width or 0
        info.height = self._height or 0
        # No intrinsics: this camera has never been calibrated, and publishing
        # invented numbers would silently corrupt anything that trusts them.
        # Run camera_calibration and fill these in before doing metric vision.
        self._info_pub.publish(info)

    def _report(self):
        now = time.monotonic()
        elapsed = now - self._last_report
        if elapsed <= 0:
            return
        fps = self._frames / elapsed
        if self._frames:
            self.get_logger().info(f"{fps:.1f} fps · {self._width}x{self._height}")
        else:
            self.get_logger().warn(f"no frames from {self._url}")
        self._frames = 0
        self._last_report = now

    def destroy_node(self):
        self._running = False
        return super().destroy_node()


def _jpeg_size(data: bytes):
    """Width/height from the JPEG SOF marker, without decoding the image."""
    i = 2
    n = len(data)
    while i + 9 < n:
        if data[i] != 0xFF:
            i += 1
            continue
        marker = data[i + 1]
        # SOF0..SOF15, skipping the non-frame markers that share the range.
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            height = int.from_bytes(data[i + 5:i + 7], "big")
            width = int.from_bytes(data[i + 7:i + 9], "big")
            return width, height
        length = int.from_bytes(data[i + 2:i + 4], "big")
        if length <= 0:
            break
        i += 2 + length
    return 0, 0


def main(args=None):
    rclpy.init(args=args)
    node = Esp32CamNode()
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()


if __name__ == "__main__":
    main()
