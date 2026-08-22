# ROS 2 Jazzy — the hardware stack

Six nodes: four limb controllers, the voice bridge that drives them from the
browser's speech stack, and the ESP32-CAM driver.

| File | Node | Purpose |
|---|---|---|
| `humanoid_control/arm_right.py` | `arm_right_controller` | 7 joints — right shoulder / elbow / wrist / gripper |
| `humanoid_control/arm_left.py`  | `arm_left_controller`  | 7 joints — mirror of the right arm |
| `humanoid_control/leg_right.py` | `leg_right_controller` | 6 joints — right hip / knee / ankle, gait phase 0.0 |
| `humanoid_control/leg_left.py`  | `leg_left_controller`  | 6 joints — mirror, gait phase 0.5 (antiphase) |
| `humanoid_control/voice_bridge.py` | `voice_bridge` | relay socket → limb commands + shared gait clock |
| `humanoid_control/esp32_cam.py` | `esp32_cam` | ESP32-CAM MJPEG → `sensor_msgs` camera topics |
| `humanoid_control/motion_map.py` | — | the 52-motion catalogue → per-limb commands |

## How voice reaches the joints

The conversation lives in the browser — the laptop's microphone and speaker, the
Ultravox (or NVIDIA) brain, and the tool dispatch that turns *"walk over here"*
into `perform_motion("walk_forward")`. Every decision it makes is already
broadcast on the backend's relay socket so the simulator and dashboard can
follow. `voice_bridge` joins that socket as one more listener.

```
laptop mic ─▶ browser brain ─▶ perform_motion ─▶ ws://<laptop>:8080/relay
                                                       │
                                         ┌─────────────┴─────────────┐
                                         ▼                           ▼
                                  3D simulator                 voice_bridge
                                                                     │
                           ┌──────────────┬──────────────┬───────────┴──┐
                           ▼              ▼              ▼              ▼
                     arm_right       arm_left       leg_right       leg_left
```

Listening on the relay rather than adding a ROS-specific endpoint is what keeps
the simulator and the hardware in lockstep: both consume the identical event, so
the robot cannot end up doing something different from what the operator is
watching on screen. It also means the bridge needs nothing from the browser —
no code in `frontend/` knows ROS 2 exists.

Power off in the browser publishes `status: offline`, and the bridge stands the
robot down when it sees it. A robot left walking after the operator hit the power
button is the one failure this bridge must not have.

## Build and run

```bash
mkdir -p ~/ros2_ws/src && cp -r ros2/humanoid_control ~/ros2_ws/src/
cd ~/ros2_ws && colcon build --packages-select humanoid_control
source install/setup.bash
```

`voice_bridge` needs the `websockets` package (≥12, for its sync client):

```bash
pip install "websockets>=12"
```

Everything at once — `laptop_ip` is the machine running `start.bat`:

```bash
ros2 launch humanoid_control humanoid.launch.py laptop_ip:=192.168.137.1
```

Bring the stack up without commanding a single servo, to check that speech is
arriving before anything can move:

```bash
ros2 launch humanoid_control humanoid.launch.py dry_run:=true
```

Then talk to the robot and watch:

```bash
ros2 topic echo /robot/motion
```

### Individual nodes

```bash
ros2 run humanoid_control voice_bridge --ros-args -p relay_url:=ws://192.168.137.1:8080/relay
```

```bash
ros2 run humanoid_control esp32_cam --ros-args -p url:=http://192.168.137.1:8080/api/camera/stream
```

```bash
ros2 topic pub --once /arm_right_controller/command std_msgs/String "{data: handshake}"
```

Note the `_controller` suffix: the limb nodes are named `arm_right_controller`,
and their `~/command` topic resolves under the node name. (Earlier revisions of
this file said `/arm_right/command`, which silently published into a topic
nothing was subscribed to.)

## The camera

`esp32_cam` defaults to `http://<laptop>:8080/api/camera/stream` — the robot
backend's proxy — **not** the camera itself. The ESP32's web server holds one
connection for the whole duration of an MJPEG stream, so whichever client
connects first locks out every other one. The browser that acts as the robot's
head needs that feed too, and the proxy is what lets both have it: the backend
takes the single upstream slot and fans decoded frames out locally.

Pointing `url` straight at `http://192.168.137.13:81/stream` works, but only
while nothing else is looking.

```
~/image_raw/compressed   sensor_msgs/CompressedImage   always
~/image_raw              sensor_msgs/Image             only with publish_raw:=true
~/camera_info            sensor_msgs/CameraInfo
```

Raw is off by default: decoding to `bgr8` and shipping ~900 kB per frame across
the same Wi-Fi link the JPEGs arrived on throws away exactly the bandwidth the
compression saved. `CameraInfo` carries dimensions but no intrinsics — this
camera has never been calibrated, and invented numbers would silently corrupt
anything that trusts them.

If the camera is unreachable, run the diagnostic from the repo root:

```bash
python tools/check_esp32cam.py
```

## Motion coverage

`motion_map.py` translates the voice catalogue into limb commands, and marks
each motion honestly:

| | |
|---|---|
| **full** (30) | the limbs really do this — walks, gaits, waves, handshake, squat, kicks |
| **approx** (13) | recognisably related, not the same motion — a bow plays as a crouch, because these nodes drive no waist joint |
| **none** (9) | no honest approximation exists — push-ups, lie down, cross arms, and the four head motions |

Unsupported motions hold position and say so, on the node's log *and* in the
dashboard's activity feed. They deliberately do not fall back to some other
gesture: the operator asked for a specific motion, and quietly performing a
different one is worse than performing none.

The head motions (`nod_yes`, `shake_no`, `tilt_head`, `look_around`) are
republished on `/head/command` regardless, so a neck node can be added later
without editing the map.

The table is validated at import: if a gesture is renamed in `arm_right.py`, the
bridge fails to start instead of quietly doing nothing for that one motion.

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

## The gait clock

Each leg can run its own phase clock, but two free-running clocks drift apart,
and two legs that have drifted out of antiphase are a robot on the floor. The
launch file therefore starts both legs with `use_external_clock:=true` and lets
`voice_bridge` publish the single `/gait/phase` ramp; `phase_offset` (0.0 right,
0.5 left) keeps them opposed off that one clock.

The stride periods in `motion_map.GAIT_PERIODS` must match the `GAITS` table in
the leg nodes — the bridge ramps the phase at that rate, and a mismatch makes
the clock run at a different speed from the joint curves generated off it.

## Topics

```
voice_bridge
  /arm_right_controller/command   std_msgs/String    gesture name
  /arm_left_controller/command    std_msgs/String
  /leg_right_controller/command   std_msgs/String    gait or pose name
  /leg_left_controller/command    std_msgs/String
  /gait/phase                     std_msgs/Float32   shared 0..1 stride clock
  /head/command                   std_msgs/String    for a future neck node
  /robot/motion                   std_msgs/String    what is running now
  /robot/expression               std_msgs/String
  /robot/speaking                 std_msgs/Bool
  /robot/online                   std_msgs/Bool      relay socket connected

per limb node
  ~/command         std_msgs/String        motion name, or stop/home
  ~/joint_command   sensor_msgs/JointState direct angle override (teleop)
  ~/state           sensor_msgs/JointState currently commanded pose
  ~/busy            std_msgs/Bool          arms: gesture in progress
  ~/stance          std_msgs/Bool          legs: True while load-bearing
  <controller>/joint_trajectory
                    trajectory_msgs/JointTrajectory   → ros2_control
```

Each limb file is deliberately self-contained, which duplicates some structure
between the left/right pairs on purpose: a single file can be copied onto a
robot without dragging a shared base module along. `motion_map.py` is the one
exception, because a mapping table that exists in two copies is a mapping table
that will disagree with itself.
