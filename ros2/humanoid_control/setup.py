from setuptools import find_packages, setup

package_name = "humanoid_control"

setup(
    name=package_name,
    version="0.1.0",
    packages=find_packages(exclude=["test"]),
    data_files=[
        ("share/ament_index/resource_index/packages", ["resource/" + package_name]),
        ("share/" + package_name, ["package.xml"]),
    ],
    install_requires=["setuptools"],
    zip_safe=True,
    maintainer="Shyam Prasath S",
    maintainer_email="thirdclaudeacc@gmail.com",
    description="Per-limb joint controllers for the humanoid robot (ROS 2 Jazzy).",
    license="MIT",
    tests_require=["pytest"],
    entry_points={
        "console_scripts": [
            "arm_right = humanoid_control.arm_right:main",
            "arm_left  = humanoid_control.arm_left:main",
            "leg_right = humanoid_control.leg_right:main",
            "leg_left  = humanoid_control.leg_left:main",
        ],
    },
)
