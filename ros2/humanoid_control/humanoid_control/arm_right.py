#!/usr/bin/env python3
"""Right-arm joint controller — ROS 2 Jazzy.

Standalone reference node for the physical humanoid. NOT wired into the web
simulation or the voice stack: those run entirely in the browser. This is kept
here so the arm can be driven on real hardware later without redesigning the
motion vocabulary, and it is deliberately self-contained so a single file can
be lifted straight onto a robot.

Interface
---------
subscribes  ~/command            std_msgs/String        gesture name
subscribes  ~/joint_command      sensor_msgs/JointState  direct angle override
publishes   <controller>/joint_trajectory
                                 trajectory_msgs/JointTrajectory
publishes   ~/state              sensor_msgs/JointState  current commanded pose
publishes   ~/busy               std_msgs/Bool           gesture in progress

Run
---
    ros2 run humanoid_control arm_right
    ros2 topic pub --once /arm_right/command std_msgs/String "{data: wave_hello}"

Sign convention (matches frontend/src/humanoid.js so poses port over 1:1):
    shoulder_pitch  + = arm swings FORWARD
    shoulder_roll   + = arm abducts AWAY from the torso
    shoulder_yaw    + = arm rotates toward the robot's left
    elbow           + = flexion (hand toward the face)
    gripper         0 = open, 1 = closed fist
"""

import math

import rclpy
from rclpy.node import Node
from builtin_interfaces.msg import Duration
from std_msgs.msg import Bool, String
from sensor_msgs.msg import JointState
from trajectory_msgs.msg import JointTrajectory, JointTrajectoryPoint

SIDE = "right"

JOINTS = [
    "r_shoulder_pitch",
    "r_shoulder_roll",
    "r_shoulder_yaw",
    "r_elbow",
    "r_wrist_pitch",
    "r_wrist_roll",
    "r_gripper",
]

# (min, max) radians per joint, in JOINTS order. The gripper is normalised 0..1.
LIMITS = [
    (-2.60, 2.60),
    (-0.20, 3.05),
    (-1.60, 1.60),
    (0.00, 2.45),
    (-1.20, 1.20),
    (-1.60, 1.60),
    (0.00, 1.00),
]

HOME = [0.0, 0.12, 0.0, 0.20, 0.0, 0.0, 0.0]

# Each gesture is a list of (seconds_from_start, pose) waypoints. Poses use the
# JOINTS order above. Names match the motion catalogue the voice model calls, so
# a gesture the simulator plays maps to the same id here.
GESTURES = {
    "wave_hi": [
        (0.5, [0.00, 1.57, 0.00, 1.50, 0.00, 0.00, 0.0]),
        (0.9, [0.00, 1.57, 0.00, 2.50, 0.00, 0.00, 0.0]),
        (1.3, [0.00, 1.57, 0.00, 0.50, 0.00, 0.00, 0.0]),
        (1.7, [0.00, 1.57, 0.00, 2.50, 0.00, 0.00, 0.0]),
        (2.1, [0.00, 1.57, 0.00, 0.50, 0.00, 0.00, 0.0]),
        (2.8, HOME),
    ],
    "wave_hello": [
        (0.5, [0.35, 1.54, 0.00, 1.25, 0.20, 0.00, 0.0]),
        (0.9, [0.35, 1.54, 0.00, 1.25, 0.20, 0.75, 0.0]),
        (1.3, [0.35, 1.54, 0.00, 1.25, 0.20, -0.75, 0.0]),
        (1.7, [0.35, 1.54, 0.00, 1.25, 0.20, 0.75, 0.0]),
        (2.1, [0.35, 1.54, 0.00, 1.25, 0.20, -0.75, 0.0]),
        (2.8, HOME),
    ],
    "wave_goodbye": [
        (0.6, [0.25, 1.84, 0.00, 0.85, 0.20, 0.00, 0.0]),
        (1.2, [0.25, 1.84, 0.00, 0.85, 0.20, 0.60, 0.0]),
        (1.8, [0.25, 1.84, 0.00, 0.85, 0.20, -0.60, 0.0]),
        (2.4, [0.25, 1.84, 0.00, 0.85, 0.20, 0.60, 0.0]),
        (3.0, HOME),
    ],
    "handshake": [
        (0.8, [1.02, 0.34, -0.24, 0.85, 0.25, 0.00, 0.0]),
        (1.1, [1.02, 0.34, -0.24, 0.85, 0.25, 0.00, 0.75]),
        (1.5, [1.18, 0.34, -0.24, 0.55, 0.25, 0.00, 0.75]),
        (1.9, [0.86, 0.34, -0.24, 0.85, 0.25, 0.00, 0.75]),
        (2.3, [1.18, 0.34, -0.24, 0.55, 0.25, 0.00, 0.75]),
        (2.7, [1.02, 0.34, -0.24, 0.85, 0.25, 0.00, 0.0]),
        (3.4, HOME),
    ],
    "high_five": [
        (0.5, [0.90, 1.27, 0.00, 0.90, -0.30, 0.00, 0.0]),
        (0.8, [0.55, 1.27, 0.00, 0.55, -0.30, 0.00, 0.0]),
        (1.6, HOME),
    ],
    "salute": [
        (0.4, [0.30, 1.17, -0.45, 2.35, 0.00, -0.35, 0.0]),
        (1.4, [0.30, 1.17, -0.45, 2.35, 0.00, -0.35, 0.0]),
        (2.2, HOME),
    ],
    "point_forward": [
        (0.6, [1.42, 0.17, -0.12, 0.12, 0.00, 0.00, 0.85]),
        (1.6, [1.42, 0.17, -0.12, 0.12, 0.00, 0.00, 0.85]),
        (2.2, HOME),
    ],
    "thumbs_up": [
        (0.5, [0.55, 0.47, -0.35, 1.75, 0.00, -0.55, 1.0]),
        (1.4, [0.55, 0.47, -0.35, 1.75, 0.00, -0.55, 1.0]),
        (2.0, HOME),
    ],
    "clap": [
        (0.5, [0.85, 0.52, -0.55, 1.55, 0.00, 0.00, 0.0]),
        (0.8, [0.85, 0.22, -0.55, 1.55, 0.00, 0.00, 0.0]),
        (1.1, [0.85, 0.52, -0.55, 1.55, 0.00, 0.00, 0.0]),
        (1.4, [0.85, 0.22, -0.55, 1.55, 0.00, 0.00, 0.0]),
        (1.7, [0.85, 0.52, -0.55, 1.55, 0.00, 0.00, 0.0]),
        (2.4, HOME),
    ],
    "reach_forward": [
        (0.8, [1.45, 0.22, 0.00, 0.15, -0.25, 0.00, 0.0]),
        (1.8, [1.45, 0.22, 0.00, 0.15, -0.25, 0.00, 0.0]),
        (2.4, HOME),
    ],
    "pick_up": [
        (0.9, [1.15, 0.22, 0.00, 0.25, 0.30, 0.00, 0.0]),
        (1.3, [1.15, 0.22, 0.00, 0.25, 0.30, 0.00, 1.0]),
        (2.2, [0.95, 0.22, -0.20, 1.60, 0.30, 0.00, 1.0]),
        (3.0, [0.95, 0.22, -0.20, 1.60, 0.30, 0.00, 1.0]),
    ],
    "place_down": [
        (1.0, [1.10, 0.22, 0.00, 0.25, 0.30, 0.00, 1.0]),
        (1.4, [1.10, 0.22, 0.00, 0.25, 0.30, 0.00, 0.0]),
        (2.4, HOME),
    ],
    "offer_hand": [
        (0.7, [0.95, 0.37, -0.22, 1.05, -0.55, -0.45, 0.0]),
        (1.7, [0.95, 0.37, -0.22, 1.05, -0.55, -0.45, 0.0]),
        (2.4, HOME),
    ],
    "t_pose": [
        (1.0, [0.0, math.pi / 2, 0.0, 0.0, 0.0, 0.0, 0.0]),
        (2.5, [0.0, math.pi / 2, 0.0, 0.0, 0.0, 0.0, 0.0]),
    ],
    "home": [(1.0, HOME)],
}


def clamp_pose(pose):
    """Clamp a waypoint into the joint limits. A commanded angle past a hard
    stop is how you strip a gearbox, so this is applied to every point."""
    return [min(max(v, lo), hi) for v, (lo, hi) in zip(pose, LIMITS)]


class ArmRightNode(Node):
    def __init__(self):
        super().__init__(f"arm_{SIDE}_controller")

        self.declare_parameter("controller", f"/arm_{SIDE}_controller")
        self.declare_parameter("state_rate_hz", 20.0)
        self.declare_parameter("time_scale", 1.0)

        controller = self.get_parameter("controller").value
        self._time_scale = float(self.get_parameter("time_scale").value)

        self._traj_pub = self.create_publisher(JointTrajectory, f"{controller}/joint_trajectory", 10)
        self._state_pub = self.create_publisher(JointState, "~/state", 10)
        self._busy_pub = self.create_publisher(Bool, "~/busy", 10)

        self.create_subscription(String, "~/command", self._on_command, 10)
        self.create_subscription(JointState, "~/joint_command", self._on_joint_command, 10)

        self._pose = list(HOME)
        self._busy_until = self.get_clock().now()

        rate = float(self.get_parameter("state_rate_hz").value)
        self.create_timer(1.0 / max(rate, 1.0), self._publish_state)

        self.get_logger().info(
            f"arm_{SIDE}_controller ready · {len(JOINTS)} joints · "
            f"{len(GESTURES)} gestures · publishing to {controller}/joint_trajectory"
        )
        self._send(GESTURES["home"])

    # ---------------- command handling ----------------
    def _on_command(self, msg: String):
        name = msg.data.strip().lower()
        if name in ("stop", "cancel", "halt"):
            # Re-issuing a single home waypoint replaces the queued trajectory,
            # which is how you abort on ros2_control without a cancel goal.
            self._busy_until = self.get_clock().now()
            self._send(GESTURES["home"])
            self.get_logger().info("stopped — returning to home")
            return

        gesture = GESTURES.get(name)
        if gesture is None:
            self.get_logger().warn(f"unknown gesture '{name}' · known: {sorted(GESTURES)}")
            return

        if self._is_busy():
            self.get_logger().warn(f"busy — ignoring '{name}'")
            return

        self._send(gesture)
        self.get_logger().info(f"gesture '{name}' dispatched ({len(gesture)} waypoints)")

    def _on_joint_command(self, msg: JointState):
        """Direct angle override, for teleop and calibration. Only the joints
        this arm owns are read, so a whole-body JointState can be broadcast."""
        pose = list(self._pose)
        for name, position in zip(msg.name, msg.position):
            if name in JOINTS:
                pose[JOINTS.index(name)] = position
        self._send([(0.4, pose)])

    # ---------------- trajectory output ----------------
    def _send(self, waypoints):
        traj = JointTrajectory()
        traj.joint_names = list(JOINTS)
        for t, pose in waypoints:
            pt = JointTrajectoryPoint()
            pt.positions = clamp_pose(pose)
            pt.velocities = [0.0] * len(JOINTS)
            scaled = t * self._time_scale
            pt.time_from_start = Duration(sec=int(scaled), nanosec=int((scaled % 1.0) * 1e9))
            traj.points.append(pt)

        traj.header.stamp = self.get_clock().now().to_msg()
        self._traj_pub.publish(traj)

        self._pose = clamp_pose(waypoints[-1][1])
        total = waypoints[-1][0] * self._time_scale
        self._busy_until = self.get_clock().now() + rclpy.duration.Duration(seconds=total)

    def _is_busy(self):
        return self.get_clock().now() < self._busy_until

    def _publish_state(self):
        state = JointState()
        state.header.stamp = self.get_clock().now().to_msg()
        state.name = list(JOINTS)
        state.position = list(self._pose)
        self._state_pub.publish(state)
        self._busy_pub.publish(Bool(data=self._is_busy()))


def main(args=None):
    rclpy.init(args=args)
    node = ArmRightNode()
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
