#!/usr/bin/env bash
# Bring the ROS 2 stack up from Windows. Called by start.bat via
# `wsl --cd ...\ros2 -e bash ./start_ros2.sh`, so $PWD is this directory
# and the package source sits at ./humanoid_control.
#
# Everything here is about one problem: WSL 2 is NAT'd. The nodes' own
# defaults (192.168.137.1) are the Windows hotspot address, which is not
# reachable from inside WSL — the backend has to be addressed by the WSL
# gateway instead. That address changes between boots, so it is looked up
# rather than written down.
# Not `set -u`: ROS 2's own setup.bash reads unbound variables and would abort.
set -o pipefail

WS="$HOME/hr_ws"
SRC="$PWD/humanoid_control"

say() { printf '\n\033[1;36m[ros2]\033[0m %s\n' "$*"; }
die() { printf '\n\033[1;31m[ros2]\033[0m %s\n\n' "$*"; read -r -p "Press Enter to close…" _; exit 1; }

# ---- ROS 2 ---------------------------------------------------------------
setup=$(ls -1 /opt/ros/*/setup.bash 2>/dev/null | head -1)
[ -n "$setup" ] || die "No ROS 2 found in /opt/ros. Install it in WSL first."
# shellcheck disable=SC1090
source "$setup"
say "ROS 2 $ROS_DISTRO"

# ---- workspace -----------------------------------------------------------
# Build on first run, and rebuild whenever a source file is newer than the
# last build. Building inside $HOME rather than /mnt/c: colcon on a DrvFs
# mount is slow and trips over Windows file permissions.
needs_build=0
[ -f "$WS/install/setup.bash" ] || needs_build=1
if [ $needs_build -eq 0 ] && [ -n "$(find "$SRC" -newer "$WS/install/setup.bash" -name '*.py' -print -quit 2>/dev/null)" ]; then
    needs_build=1
    say "sources changed — rebuilding"
fi

if [ $needs_build -eq 1 ]; then
    say "building humanoid_control…"
    mkdir -p "$WS/src" || die "cannot create $WS"
    rm -rf "$WS/src/humanoid_control"
    cp -r "$SRC" "$WS/src/" || die "cannot copy package from $SRC"
    ( cd "$WS" && colcon build --packages-select humanoid_control ) || die "colcon build failed"
fi
# shellcheck disable=SC1091
source "$WS/install/setup.bash"

# ---- python deps ---------------------------------------------------------
# voice_bridge needs `websockets`. Prefer the system package; fall back to a
# vendored copy in ~/vendor so this works without sudo.
[ -d "$HOME/vendor" ] && export PYTHONPATH="$HOME/vendor:${PYTHONPATH:-}"
if ! python3 -c 'import websockets' 2>/dev/null; then
    die "python3 'websockets' is missing — install it with:
       sudo apt install -y python3-websockets
   (voice_bridge cannot reach the relay without it)"
fi

# ---- where is the backend? ----------------------------------------------
# The Windows host, as seen from inside WSL.
GW=$(ip route show default | awk '{print $3}' | head -1)
[ -n "$GW" ] || die "could not determine the WSL gateway address"

say "waiting for the backend on $GW:8080…"
for i in $(seq 1 40); do
    if curl -sf -m 2 -o /dev/null "http://$GW:8080/api/camera/config"; then
        say "backend is up"
        break
    fi
    [ "$i" = 40 ] && die "backend never came up on http://$GW:8080
   Start it first (start.bat runs it), and if it is running, allow
   python.exe through the Windows firewall on the WSL network."
    sleep 1
done

say "launching six nodes · laptop_ip=$GW"
exec ros2 launch humanoid_control humanoid.launch.py laptop_ip:="$GW" "$@"
