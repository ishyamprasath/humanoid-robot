#!/usr/bin/env python3
"""Voice bridge — the browser's voice stack drives the physical limbs.

The conversation lives in the browser: the laptop's microphone and speaker, the
Ultravox (or NVIDIA) brain, and the tool dispatch that turns "walk over here"
into `perform_motion("walk_forward")`. Every decision it makes is already
broadcast on the backend's relay socket so the simulator and dashboard can
follow along. This node joins that socket as one more listener and drives real
joints from the same events.

    laptop mic ─▶ browser brain ─▶ perform_motion ─▶ ws://host:8080/relay
                                                          │
                                            ┌─────────────┴─────────────┐
                                            ▼                           ▼
                                     3D simulator                 voice_bridge
                                                                        │
                              ┌──────────────┬──────────────┬───────────┴──┐
                              ▼              ▼              ▼              ▼
                        arm_right       arm_left       leg_right       leg_left

Subscribing to the relay rather than adding a ROS-specific endpoint is what
keeps the simulator and the hardware in lockstep: they consume the identical
event, so the robot cannot end up doing something different from what the
operator sees on screen.

Interface
---------
publishes  /arm_right_controller/command   std_msgs/String
publishes  /arm_left_controller/command    std_msgs/String
publishes  /leg_right_controller/command   std_msgs/String
publishes  /leg_left_controller/command    std_msgs/String
publishes  /gait/phase                     std_msgs/Float32   shared stride clock
publishes  /head/command                   std_msgs/String    for a future neck node
publishes  /robot/motion                   std_msgs/String    what is running now
publishes  /robot/expression               std_msgs/String
publishes  /robot/speaking                 std_msgs/Bool
publishes  /robot/online                   std_msgs/Bool

Run
---
    ros2 run humanoid_control voice_bridge --ros-args -p relay_url:=ws://192.168.137.1:8080/relay

Everything is safe to run with the limb nodes absent — this node only publishes.
"""

import json
import queue
import threading
import time

import rclpy
from rclpy.node import Node
from std_msgs.msg import Bool, Float32, String

from humanoid_control import motion_map
from humanoid_control.motion_map import APPROX, NONE

try:
    from websockets.sync.client import connect as ws_connect
except ImportError:  # pragma: no cover - dependency check, not logic
    ws_connect = None


# Relay event types this node acts on. Everything else on the socket
# (transcripts, logs, WebRTC signalling) is deliberately ignored.
MOTION_EVENTS = ("motion", "test_motion")


class VoiceBridge(Node):
    def __init__(self):
        super().__init__("voice_bridge")

        self.declare_parameter("relay_url", "ws://192.168.137.1:8080/relay")
        self.declare_parameter("arm_right_topic", "/arm_right_controller/command")
        self.declare_parameter("arm_left_topic", "/arm_left_controller/command")
        self.declare_parameter("leg_right_topic", "/leg_right_controller/command")
        self.declare_parameter("leg_left_topic", "/leg_left_controller/command")
        self.declare_parameter("gait_rate_hz", 50.0)
        self.declare_parameter("tick_rate_hz", 20.0)
        self.declare_parameter("reconnect_delay_s", 3.0)
        # Log the command instead of publishing it. For bringing the stack up on
        # a bench without power to the servos.
        self.declare_parameter("dry_run", False)

        self._relay_url = self.get_parameter("relay_url").value
        self._dry_run = bool(self.get_parameter("dry_run").value)
        self._reconnect_delay = float(self.get_parameter("reconnect_delay_s").value)

        self._pubs = {
            "arm_right": self.create_publisher(String, self.get_parameter("arm_right_topic").value, 10),
            "arm_left": self.create_publisher(String, self.get_parameter("arm_left_topic").value, 10),
            "leg_right": self.create_publisher(String, self.get_parameter("leg_right_topic").value, 10),
            "leg_left": self.create_publisher(String, self.get_parameter("leg_left_topic").value, 10),
        }
        self._phase_pub = self.create_publisher(Float32, "/gait/phase", 10)
        self._head_pub = self.create_publisher(String, "/head/command", 10)
        self._motion_pub = self.create_publisher(String, "/robot/motion", 10)
        self._expr_pub = self.create_publisher(String, "/robot/expression", 10)
        self._speak_pub = self.create_publisher(Bool, "/robot/speaking", 10)
        self._online_pub = self.create_publisher(Bool, "/robot/online", 10)

        # --- active plan state -------------------------------------------
        self._motion = "stand"
        self._plan = None
        self._step_index = 0
        self._step_deadline = 0.0
        self._gait = None
        self._phase = 0.0
        self._connected = False

        # The websocket runs on its own thread; ROS publishing happens only on
        # the executor thread, so events cross over through this queue rather
        # than being published from under the socket.
        self._inbox: queue.Queue = queue.Queue(maxsize=256)
        self._outbox: queue.Queue = queue.Queue(maxsize=64)

        tick_hz = float(self.get_parameter("tick_rate_hz").value)
        self.create_timer(1.0 / max(tick_hz, 1.0), self._tick)

        gait_hz = float(self.get_parameter("gait_rate_hz").value)
        self._gait_dt = 1.0 / max(gait_hz, 1.0)
        self.create_timer(self._gait_dt, self._tick_gait)

        if ws_connect is None:
            self.get_logger().error(
                "the `websockets` package is missing — install it with "
                "`pip install websockets` (>=12). The bridge cannot reach the relay without it."
            )
        else:
            self._ws_thread = threading.Thread(target=self._ws_loop, daemon=True)
            self._ws_thread.start()

        self.get_logger().info(
            f"voice_bridge ready · relay={self._relay_url} · {motion_map.summary()}"
            + (" · DRY RUN (nothing is published to the limbs)" if self._dry_run else "")
        )

    # ------------------------------------------------------------------
    # relay socket (background thread)
    # ------------------------------------------------------------------
    def _ws_loop(self):
        """Stay attached to the relay for as long as the node lives.

        The laptop's server restarts far more often than the robot does, so a
        dropped socket is normal operation, not an error worth stopping for.
        """
        while rclpy.ok():
            try:
                with ws_connect(self._relay_url, open_timeout=8) as ws:
                    self._connected = True
                    self.get_logger().info(f"relay connected — {self._relay_url}")
                    self._say_on_relay("ROS 2 bridge connected — limbs are live")

                    while rclpy.ok():
                        # Drain anything the node wants to announce back to the
                        # dashboard before blocking on the next inbound message.
                        while True:
                            try:
                                ws.send(self._outbox.get_nowait())
                            except queue.Empty:
                                break

                        try:
                            raw = ws.recv(timeout=0.25)
                        except TimeoutError:
                            continue

                        try:
                            msg = json.loads(raw)
                        except (ValueError, TypeError):
                            continue
                        if not isinstance(msg, dict) or "type" not in msg:
                            continue
                        try:
                            self._inbox.put_nowait(msg)
                        except queue.Full:
                            # A backlog means the tick loop has stalled; the
                            # newest command matters more than a queued old one.
                            try:
                                self._inbox.get_nowait()
                                self._inbox.put_nowait(msg)
                            except (queue.Empty, queue.Full):
                                pass
            except Exception as e:
                if self._connected:
                    self.get_logger().warn(f"relay disconnected: {type(e).__name__}: {e}")
                else:
                    self.get_logger().warn(
                        f"relay unreachable ({type(e).__name__}) — retrying {self._relay_url}"
                    )
            finally:
                self._connected = False

            time.sleep(self._reconnect_delay)

    def _say_on_relay(self, text: str):
        """Put a line in the dashboard's activity feed. The operator otherwise
        has no way to tell from the browser whether the hardware is listening."""
        try:
            self._outbox.put_nowait(json.dumps({"type": "log", "payload": {"kind": "action", "text": f"[ros2] {text}"}}))
        except queue.Full:
            pass

    # ------------------------------------------------------------------
    # event handling (executor thread)
    # ------------------------------------------------------------------
    def _tick(self):
        while True:
            try:
                msg = self._inbox.get_nowait()
            except queue.Empty:
                break
            self._handle(msg.get("type"), msg.get("payload") or {})

        self._advance_plan()
        self._online_pub.publish(Bool(data=self._connected))

    def _handle(self, kind: str, payload: dict):
        if kind in MOTION_EVENTS:
            motion = payload.get("motion")
            if motion:
                self._start_motion(str(motion))
            return

        if kind == "expression":
            emotion = payload.get("emotion")
            if emotion:
                self._expr_pub.publish(String(data=str(emotion)))
            return

        if kind == "speaking":
            self._speak_pub.publish(Bool(data=bool(payload.get("speaking"))))
            return

        if kind == "status":
            # Power off in the browser must stop the hardware too. A robot left
            # walking after the operator hit the power button is the exact
            # failure this bridge has to not have.
            if str(payload.get("state", "")).lower() in ("offline", "off", "error"):
                self.get_logger().info("browser reports offline — standing down")
                self._start_motion("stand")
            return

    def _start_motion(self, motion: str):
        plan = motion_map.plan_for(motion)
        if plan is None:
            self.get_logger().warn(f"unknown motion '{motion}' — ignoring")
            self._say_on_relay(f"unknown motion '{motion}'")
            return

        self._motion = motion
        self._motion_pub.publish(String(data=motion))

        if motion in motion_map.HEAD_MOTIONS:
            # No neck node today, but publish anyway: dropping one in later
            # should not mean editing this file.
            self._head_pub.publish(String(data=motion))

        if plan.support == NONE:
            self.get_logger().warn(f"'{motion}' is not supported on hardware — {plan.note}")
            self._say_on_relay(f"'{motion}' not supported on hardware — {plan.note}")
            # Hold whatever pose we're in. Deliberately not falling back to a
            # different motion: the operator asked for this one.
            self._plan = None
            self._gait = None
            return

        if plan.support == APPROX:
            self.get_logger().info(f"'{motion}' approximated — {plan.note}")
            self._say_on_relay(f"'{motion}' approximated — {plan.note}")

        self._plan = plan
        self._step_index = 0
        self._step_deadline = 0.0

        if plan.gait:
            self._gait = plan.gait
            self._phase = 0.0
        else:
            self._gait = None

        if plan.steps:
            self._apply_step(plan.steps[0])
            self._step_deadline = time.monotonic() + plan.steps[0].hold

    def _advance_plan(self):
        if self._plan is None or not self._plan.steps:
            return
        if time.monotonic() < self._step_deadline:
            return

        nxt = self._step_index + 1
        if nxt >= len(self._plan.steps):
            if not self._plan.loop:
                # A one-shot plan is finished; the limb nodes hold their last
                # commanded pose, so there is nothing left to send.
                self._plan = None
                return
            nxt = 0

        self._step_index = nxt
        step = self._plan.steps[nxt]
        self._apply_step(step)
        self._step_deadline = time.monotonic() + step.hold

    def _apply_step(self, step):
        for limb in ("arm_right", "arm_left", "leg_right", "leg_left"):
            command = getattr(step, limb)
            if command is None:
                continue  # leave this limb where it is
            if self._dry_run:
                self.get_logger().info(f"[dry-run] {limb} ← {command}")
                continue
            self._pubs[limb].publish(String(data=command))

    # ------------------------------------------------------------------
    # shared gait clock
    # ------------------------------------------------------------------
    def _tick_gait(self):
        """Drive /gait/phase while a gait is running.

        Each leg node can free-run its own clock, but two free-running clocks
        drift and the legs stop being antiphase — which on a bipedal robot is a
        fall. One clock published here, consumed by both legs with their own
        phase_offset, is what keeps the stride locked.
        """
        if not self._gait:
            return
        period = motion_map.GAIT_PERIODS.get(self._gait, 1.05)
        self._phase = (self._phase + self._gait_dt / period) % 1.0
        self._phase_pub.publish(Float32(data=float(self._phase)))


def main(args=None):
    rclpy.init(args=args)
    node = VoiceBridge()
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
