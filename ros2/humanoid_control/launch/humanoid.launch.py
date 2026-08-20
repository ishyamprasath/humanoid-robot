#!/usr/bin/env python3
"""Bring up the whole robot: four limbs, the voice bridge and the camera.

    ros2 launch humanoid_control humanoid.launch.py laptop_ip:=192.168.137.1

`laptop_ip` is the machine running the backend (`start.bat`) — the one holding
the microphone, the speaker and the brain. On a Windows mobile hotspot named
"Robot" that is 192.168.137.1, which is why it is the default.

Both legs run on the shared `/gait/phase` clock published by the voice bridge.
Per-leg free-running clocks drift apart, and two legs that have drifted out of
antiphase are a robot on the floor.

    ros2 launch humanoid_control humanoid.launch.py dry_run:=true

brings the stack up without commanding any servo — useful for checking that
speech reaches the limbs before anything can move.
"""

from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument
from launch.substitutions import LaunchConfiguration, PythonExpression
from launch_ros.actions import Node
from launch_ros.parameter_descriptions import ParameterValue


def generate_launch_description():
    laptop_ip = LaunchConfiguration("laptop_ip")
    dry_run = LaunchConfiguration("dry_run")
    camera_url = LaunchConfiguration("camera_url")
    publish_raw = LaunchConfiguration("publish_raw")

    # An empty camera_url means "use the backend proxy on laptop_ip" — which is
    # the setting that lets the browser head and this node watch the same camera,
    # since the ESP32 itself only ever serves one of them.
    resolved_camera_url = PythonExpression([
        "'", camera_url, "' or 'http://", laptop_ip, ":8080/api/camera/stream'",
    ])

    return LaunchDescription([
        DeclareLaunchArgument(
            "laptop_ip", default_value="192.168.137.1",
            description="IP of the machine running the robot backend (mic, speaker, brain)."),
        DeclareLaunchArgument(
            "dry_run", default_value="false",
            description="Log limb commands instead of publishing them."),
        DeclareLaunchArgument(
            "camera_url", default_value="",
            description="MJPEG URL. Empty means the backend proxy on laptop_ip."),
        DeclareLaunchArgument(
            "publish_raw", default_value="false",
            description="Also publish sensor_msgs/Image (needs OpenCV; heavy over Wi-Fi)."),

        Node(package="humanoid_control", executable="arm_right", name="arm_right_controller",
             output="screen"),
        Node(package="humanoid_control", executable="arm_left", name="arm_left_controller",
             output="screen"),
        # use_external_clock: both legs read the voice bridge's /gait/phase
        # instead of each running its own timer.
        Node(package="humanoid_control", executable="leg_right", name="leg_right_controller",
             output="screen", parameters=[{"use_external_clock": True}]),
        Node(package="humanoid_control", executable="leg_left", name="leg_left_controller",
             output="screen", parameters=[{"use_external_clock": True}]),

        Node(package="humanoid_control", executable="voice_bridge", name="voice_bridge",
             output="screen",
             parameters=[{
                 "relay_url": ParameterValue(
                     ["ws://", laptop_ip, ":8080/relay"], value_type=str),
                 "dry_run": ParameterValue(dry_run, value_type=bool),
             }]),

        Node(package="humanoid_control", executable="esp32_cam", name="esp32_cam",
             output="screen",
             parameters=[{
                 "url": ParameterValue(resolved_camera_url, value_type=str),
                 "publish_raw": ParameterValue(publish_raw, value_type=bool),
             }]),
    ])
