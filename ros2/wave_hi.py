#!/usr/bin/env python3
import rclpy
from rclpy.node import Node
from sensor_msgs.msg import JointState
import math
from time import time

class WaveHiNode(Node):
    def __init__(self):
        super().__init__('wave_hi_node')
        # Publisher for the right arm's direct angle override (teleop)
        self.publisher = self.create_publisher(JointState, '/arm_right_controller/joint_command', 10)
        
        # We run the timer at 20 Hz
        self.timer = self.create_timer(0.05, self.timer_callback)
        self.start_time = time()
        
        self.get_logger().info('Starting "HI" wave motion on the right arm...')

    def timer_callback(self):
        msg = JointState()
        msg.header.stamp = self.get_clock().now().to_msg()
        
        # The joint names per the README sign conventions
        # msg.name will be set below
        
        # Calculate time since start
        t = time() - self.start_time
        
        # Motion profile for waving "HI"
        # 1. r_shoulder_pitch: hold at 0.0 (straight down/neutral forward-back)
        # 2. r_shoulder_roll: abduct arm away from torso to ~90 degrees (1.57 rad)
        # 3. r_elbow: oscillate back and forth to wave
        
        msg.name = ['r_shoulder_pitch', 'r_shoulder_roll', 'r_elbow']
        
        target_shoulder_pitch = 0.0
        
        # Smoothly raise the arm sideways over the first 1 second
        raise_progress = min(t, 1.0)
        target_shoulder_roll = 1.57 * raise_progress
        
        # Waving motion: oscillate the elbow
        # Only start waving after the arm is somewhat raised
        if t > 0.5:
            # Sine wave oscillation between roughly 0.5 and 2.5 rad
            target_elbow = 1.5 + math.sin(t * 5.0) * 1.0
        else:
            target_elbow = 0.0
            
        msg.position = [
            float(target_shoulder_pitch),
            float(target_shoulder_roll),
            float(target_elbow)
        ]
        
        self.publisher.publish(msg)

def main(args=None):
    rclpy.init(args=args)
    node = WaveHiNode()
    
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        node.get_logger().info('Stopping "HI" wave motion...')
    finally:
        # Before shutting down, we can optionally send a home command, 
        # but closing the node simply stops overriding if the system works that way.
        node.destroy_node()
        rclpy.shutdown()

if __name__ == '__main__':
    main()
