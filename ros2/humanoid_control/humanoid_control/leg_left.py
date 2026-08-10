#!/usr/bin/env python3
"""Left-leg joint controller — ROS 2 Jazzy.

Standalone reference node for the physical humanoid. Mirror of leg_right.py.
The joint values here are IDENTICAL to the right side, not negated: the sign
convention is side-relative ("+ = away from the midline"), so a symmetric
pose is the same numbers on both limbs and the physical direction flip lives
in the hardware driver. Only the joint names differ, plus PHASE_OFFSET = 0.5 so the
two legs walk antiphase. NOT wired into the web
simulation or the voice stack: those run entirely in the browser. It is kept
here so the biped can be driven on real hardware later using the same motion
vocabulary, and it is deliberately self-contained so a single file can be
lifted straight onto a robot.

Unlike the arms, a leg is a *phased* device: it is either in stance (bearing
load, must not be interrupted) or in swing (free to move). Gait commands are
therefore generated continuously from a phase clock rather than fired as
one-shot waypoint lists, and a `phase_offset` parameter is what makes the two
legs alternate — set it to 0.0 on one leg and 0.5 on the other.

Interface
---------
subscribes  ~/command            std_msgs/String         gait/pose name
subscribes  /gait/phase          std_msgs/Float32        shared 0..1 gait clock
subscribes  ~/joint_command      sensor_msgs/JointState  direct angle override
publishes   <controller>/joint_trajectory
                                 trajectory_msgs/JointTrajectory
publishes   ~/state              sensor_msgs/JointState  current commanded pose
publishes   ~/stance             std_msgs/Bool           True while load-bearing

Run
---
    ros2 run humanoid_control leg_left
    ros2 topic pub --once /leg_left/command std_msgs/String "{data: walk_forward}"

Sign convention (matches frontend/src/humanoid.js so poses port over 1:1):
    hip_pitch    + = thigh swings FORWARD
    hip_roll     + = leg abducts AWAY from the midline
    hip_yaw      + = toe points inward, toward the midline
    knee         + = flexion (heel toward the glute)
    ankle_pitch  + = dorsiflexion (toes up)
    ankle_roll   + = sole rolls outward
"""

import math

import rclpy
from rclpy.node import Node
from builtin_interfaces.msg import Duration
from std_msgs.msg import Bool, Float32, String
from sensor_msgs.msg import JointState
from trajectory_msgs.msg import JointTrajectory, JointTrajectoryPoint

SIDE = "left"
PHASE_OFFSET = 0.5        # antiphase to leg_right.py, which leads at 0.0

JOINTS = [
    "l_hip_pitch",
    "l_hip_roll",
    "l_hip_yaw",
    "l_knee",
    "l_ankle_pitch",
    "l_ankle_roll",
]

# (min, max) radians. Knee is single-sided: a knee that hyperextends is a
# destroyed knee, so the lower bound is hard zero.
LIMITS = [
    (-0.90, 1.80),
    (-0.35, 0.55),
    (-0.60, 0.60),
    (0.00, 2.10),
    (-0.90, 0.90),
    (-0.40, 0.40),
]

HOME = [0.0, 0.0, 0.0, 0.05, 0.0, 0.0]

# Static held poses, as (seconds, pose) waypoint lists.
POSES = {
    "stand": [(0.8, HOME)],
    "home": [(0.8, HOME)],
    "squat": [
        (1.2, [1.35, 0.14, 0.0, 1.80, 0.62, 0.0]),
        (2.2, [1.35, 0.14, 0.0, 1.80, 0.62, 0.0]),
        (3.2, HOME),
    ],
    "crouch": [
        (1.1, [1.20, 0.12, 0.0, 1.60, 0.55, 0.0]),
        (2.1, [1.20, 0.12, 0.0, 1.60, 0.55, 0.0]),
        (3.0, HOME),
    ],
    "sit_down": [(1.6, [1.52, 0.10, 0.0, 1.55, 0.10, 0.0])],
    "stand_up": [(1.8, HOME)],
    "kick": [
        (0.5, [-0.30, 0.0, 0.0, 1.15, 0.0, 0.0]),
        (0.9, [1.55, 0.0, 0.0, 0.10, -0.35, 0.0]),
        (1.6, HOME),
    ],
    "balance_lift": [
        (1.0, [0.75, 0.18, 0.0, 1.25, -0.25, 0.0]),
        (3.0, [0.75, 0.18, 0.0, 1.25, -0.25, 0.0]),
        (4.0, HOME),
    ],
    "step_out": [
        (0.6, [0.0, 0.40, 0.0, 0.45, 0.0, -0.18]),
        (1.2, HOME),
    ],
}

# Continuous gaits: (period_seconds, hip_amplitude, knee_swing, ankle_push, direction)
GAITS = {
    "walk_forward": (1.05, 0.44, 1.15, 0.30, 1.0),
    "walk_backward": (1.25, 0.30, 0.85, 0.18, -1.0),
    "run": (0.68, 0.70, 1.75, 0.45, 1.0),
    "march_in_place": (1.10, 0.70, 1.45, 0.25, 1.0),
}

TAU = 2.0 * math.pi


def clamp_pose(pose):
    return [min(max(v, lo), hi) for v, (lo, hi) in zip(pose, LIMITS)]


def _wrap(x):
    """Signed shortest angular distance — keeps the gait bumps continuous
    across the phase wraparound instead of snapping at 0/2pi."""
    return (x + math.pi) % TAU - math.pi


def _bump(theta, center, width):
    """Gaussian bump on a circular phase; the building block of the gait curves."""
    return math.exp(-((_wrap(theta - center) / width) ** 2))


def gait_pose(theta, hip_amp, knee_swing, ankle_push, direction):
    """One leg's joint angles at gait phase `theta` (0 = heel strike).

    Two knee bumps: the small loading response just after contact, then the
    large swing-phase flexion. Ankle dorsiflexes through stance and snaps into
    plantarflexion at toe-off.
    """
    hip = hip_amp * math.cos(theta) * direction
    knee = 0.10 + 0.28 * _bump(theta, 0.85, 0.9) + knee_swing * _bump(theta, 4.15, 1.15)
    ankle = (
        0.08 * math.cos(theta)
        - ankle_push * _bump(theta, 3.55, 0.75)
        + 0.18 * _bump(theta, 5.40, 0.90)
    )
    roll = 0.055 * math.sin(theta)
    return [hip, roll, 0.0, knee, ankle, -roll * 0.5]


def in_stance(theta):
    """Stance is roughly the first 60% of the cycle after heel strike."""
    return math.sin(theta) >= 0.0 or math.cos(theta) > 0.0


class LegLeftNode(Node):
    def __init__(self):
        super().__init__(f"leg_{SIDE}_controller")

        self.declare_parameter("controller", f"/leg_{SIDE}_controller")
        self.declare_parameter("phase_offset", PHASE_OFFSET)
        self.declare_parameter("gait_rate_hz", 50.0)
        self.declare_parameter("state_rate_hz", 20.0)
        self.declare_parameter("use_external_clock", False)

        controller = self.get_parameter("controller").value
        self._phase_offset = float(self.get_parameter("phase_offset").value)
        self._use_external_clock = bool(self.get_parameter("use_external_clock").value)

        self._traj_pub = self.create_publisher(JointTrajectory, f"{controller}/joint_trajectory", 10)
        self._state_pub = self.create_publisher(JointState, "~/state", 10)
        self._stance_pub = self.create_publisher(Bool, "~/stance", 10)

        self.create_subscription(String, "~/command", self._on_command, 10)
        self.create_subscription(Float32, "/gait/phase", self._on_phase, 10)
        self.create_subscription(JointState, "~/joint_command", self._on_joint_command, 10)

        self._pose = list(HOME)
        self._gait = None            # active GAITS entry, or None
        self._phase = 0.0            # 0..1
        self._external_phase = 0.0
        self._stance = True
        self._busy_until = self.get_clock().now()

        gait_rate = float(self.get_parameter("gait_rate_hz").value)
        self._gait_dt = 1.0 / max(gait_rate, 1.0)
        self.create_timer(self._gait_dt, self._tick_gait)

        state_rate = float(self.get_parameter("state_rate_hz").value)
        self.create_timer(1.0 / max(state_rate, 1.0), self._publish_state)

        self.get_logger().info(
            f"leg_{SIDE}_controller ready · phase_offset={self._phase_offset} · "
            f"{len(GAITS)} gaits, {len(POSES)} poses · publishing to "
            f"{controller}/joint_trajectory"
        )
        self._send(POSES["home"])

    # ---------------- command handling ----------------
    def _on_command(self, msg: String):
        name = msg.data.strip().lower()

        if name in ("stop", "cancel", "halt", "stand", "home", "idle"):
            self._gait = None
            self._busy_until = self.get_clock().now()
            self._send(POSES["stand"])
            self.get_logger().info("stopped — standing")
            return

        if name in GAITS:
            self._gait = GAITS[name]
            self._phase = 0.0
            self.get_logger().info(f"gait '{name}' engaged")
            return

        pose = POSES.get(name)
        if pose is None:
            self.get_logger().warn(
                f"unknown command '{name}' · gaits: {sorted(GAITS)} · poses: {sorted(POSES)}"
            )
            return

        if self._is_busy():
            self.get_logger().warn(f"busy — ignoring '{name}'")
            return

        self._gait = None
        self._send(pose)
        self.get_logger().info(f"pose '{name}' dispatched")

    def _on_phase(self, msg: Float32):
        """Shared gait clock from a whole-body walk planner. Both legs reading
        one clock is what guarantees they stay exactly antiphase, which drifting
        per-leg timers cannot."""
        self._external_phase = float(msg.data) % 1.0

    def _on_joint_command(self, msg: JointState):
        pose = list(self._pose)
        for name, position in zip(msg.name, msg.position):
            if name in JOINTS:
                pose[JOINTS.index(name)] = position
        self._gait = None
        self._send([(0.3, pose)])

    # ---------------- gait generation ----------------
    def _tick_gait(self):
        if self._gait is None:
            return
        period, hip_amp, knee_swing, ankle_push, direction = self._gait

        if self._use_external_clock:
            base = self._external_phase
        else:
            self._phase = (self._phase + self._gait_dt / period) % 1.0
            base = self._phase

        theta = ((base + self._phase_offset) % 1.0) * TAU
        pose = gait_pose(theta, hip_amp, knee_swing, ankle_push, direction)
        self._stance = in_stance(theta)
        # One short waypoint per tick: a rolling stream of small trajectories is
        # how ros2_control expects a continuously generated gait to arrive.
        self._send([(self._gait_dt * 2.0, pose)], mark_busy=False)

    # ---------------- trajectory output ----------------
    def _send(self, waypoints, mark_busy=True):
        traj = JointTrajectory()
        traj.joint_names = list(JOINTS)
        for t, pose in waypoints:
            pt = JointTrajectoryPoint()
            pt.positions = clamp_pose(pose)
            pt.velocities = [0.0] * len(JOINTS)
            pt.time_from_start = Duration(sec=int(t), nanosec=int((t % 1.0) * 1e9))
            traj.points.append(pt)

        traj.header.stamp = self.get_clock().now().to_msg()
        self._traj_pub.publish(traj)

        self._pose = clamp_pose(waypoints[-1][1])
        if mark_busy:
            total = waypoints[-1][0]
            self._busy_until = self.get_clock().now() + rclpy.duration.Duration(seconds=total)

    def _is_busy(self):
        return self.get_clock().now() < self._busy_until

    def _publish_state(self):
        state = JointState()
        state.header.stamp = self.get_clock().now().to_msg()
        state.name = list(JOINTS)
        state.position = list(self._pose)
        self._state_pub.publish(state)
        self._stance_pub.publish(Bool(data=self._stance if self._gait else True))


def main(args=None):
    rclpy.init(args=args)
    node = LegLeftNode()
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
