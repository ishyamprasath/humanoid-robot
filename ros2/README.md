# ROS 2 Jazzy — per-limb controllers

Four standalone limb nodes for the physical humanoid:

| File | Node | Joints | Purpose |
|---|---|---|---|
| `humanoid_control/arm_right.py` | `arm_right_controller` | 7 | right shoulder / elbow / wrist / gripper |
| `humanoid_control/arm_left.py`  | `arm_left_controller`  | 7 | mirror of the right arm |
| `humanoid_control/leg_right.py` | `leg_right_controller` | 6 | right hip / knee / ankle, gait phase 0.0 |
| `humanoid_control/leg_left.py`  | `leg_left_controller`  | 6 | mirror, gait phase 0.5 (antiphase) |

## These are not used by the running app

The voice stack and the 3D humanoid simulation are entirely browser-side
(`frontend/`). Nothing in the app imports, launches or talks to this package —
it is kept here as the hardware-side counterpart, so the motion vocabulary the
voice model already speaks (`walk_forward`, `handshake`, `squat`, …) has a real
joint-space implementation waiting when the physical robot is wired up.

Each file is deliberately self-contained. That duplicates some structure between
the left/right pairs, and it's on purpose: a single file can be copied onto a
robot without dragging a shared base module along.

## Sign conventions

Identical to `frontend/src/humanoid.js`, so a pose that looks right in the
simulator ports to hardware unchanged:

```
arms   shoulder_pitch  + = swings forward
       shoulder_roll   + = abducts away from the torso
       elbow           + = flexion (hand toward the face)
       gripper           0 = open, 1 = closed fist

legs   hip_pitch       + = thigh swings forward
       hip_roll        + = abducts away from the midline
       knee            + = flexion (heel toward the glute)
       ankle_pitch     + = dorsiflexion (toes up)
```

Left-side nodes invert roll and yaw. Every commanded waypoint is clamped to the
per-joint limits before publishing — a knee is limited to `[0, 2.10]` because a
hyperextending knee is a destroyed knee.

## Build and run

```bash
mkdir -p ~/ros2_ws/src && cp -r ros2/humanoid_control ~/ros2_ws/src/
cd ~/ros2_ws && colcon build --packages-select humanoid_control
source install/setup.bash
```

```bash
ros2 run humanoid_control arm_right
```

```bash
ros2 topic pub --once /arm_right/command std_msgs/String "{data: handshake}"
```

```bash
ros2 topic pub --once /leg_right/command std_msgs/String "{data: walk_forward}"
```

### Walking both legs together

Each leg can run its own phase clock, but the two will drift apart. For real
walking, publish one shared clock and set `use_external_clock`:

```bash
ros2 run humanoid_control leg_right --ros-args -p use_external_clock:=true
```

```bash
ros2 run humanoid_control leg_left --ros-args -p use_external_clock:=true
```

Then drive `/gait/phase` (`std_msgs/Float32`, ramping 0→1 per stride) from a
whole-body walk planner. `phase_offset` (0.0 right, 0.5 left) keeps them
antiphase off that single clock.

## Topics per node

```
~/command         std_msgs/String        motion name, or stop/home
~/joint_command   sensor_msgs/JointState direct angle override (teleop)
~/state           sensor_msgs/JointState currently commanded pose
~/busy            std_msgs/Bool          arms: gesture in progress
~/stance          std_msgs/Bool          legs: True while load-bearing
/gait/phase       std_msgs/Float32       legs: shared 0..1 stride clock
<controller>/joint_trajectory
                  trajectory_msgs/JointTrajectory   → ros2_control
```
