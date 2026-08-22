#!/usr/bin/env python3
"""Motion catalogue → per-limb commands.

The voice model speaks one vocabulary (the 52 ids in `frontend/src/motions.js`)
and the limb nodes speak another (14 arm gestures, 9 leg poses, 4 gaits). This
module is the translation between them, kept in one file so `voice_bridge.py`
stays a transport and the mapping can be reviewed as a table.

Three levels of support, and the distinction is deliberately visible rather than
hidden behind a best-effort fallback:

    FULL    the limbs have a real implementation of this motion
    APPROX  it plays as something recognisably related, but it is not the motion
            the simulator shows — a bow becomes a crouch, because these nodes
            drive no waist joint
    NONE    no honest approximation exists; the bridge holds position and says
            so instead of moving the robot in a way nobody asked for

A `plan` is a list of steps. Most motions are one step. Looping motions
(push-ups, jumping jacks, dance) are a cycle the bridge repeats until the next
motion arrives or `stop_motion` is called, which is what makes them behave the
same way here as they do in the simulator.
"""

from dataclasses import dataclass, field
from typing import Optional

FULL = "full"
APPROX = "approx"
NONE = "none"

# Commands the limb nodes actually accept, mirrored here so a typo in the table
# below fails loudly at import time instead of as a runtime warning on the robot.
ARM_COMMANDS = {
    "wave_hello", "wave_goodbye", "handshake", "high_five", "salute",
    "point_forward", "thumbs_up", "clap", "reach_forward", "pick_up",
    "place_down", "offer_hand", "t_pose", "home", "stop", "wave_hi",
}
LEG_POSES = {
    "stand", "home", "squat", "crouch", "sit_down", "stand_up", "kick",
    "balance_lift", "step_out", "stop",
}
LEG_GAITS = {"walk_forward", "walk_backward", "run", "march_in_place"}

# Stride period per gait, in seconds. These MUST match the GAITS table in
# leg_right.py / leg_left.py: the bridge publishes /gait/phase as a 0..1 ramp at
# this rate, and a mismatch makes the shared clock run at a different speed from
# the joint curves the legs generate off it — the legs would fight the clock.
GAIT_PERIODS = {
    "walk_forward": 1.05,
    "walk_backward": 1.25,
    "run": 0.68,
    "march_in_place": 1.10,
}
LEG_COMMANDS = LEG_POSES | LEG_GAITS


@dataclass
class Step:
    """One pose held for `hold` seconds. `None` leaves a limb where it is."""
    arm_right: Optional[str] = None
    arm_left: Optional[str] = None
    leg_right: Optional[str] = None
    leg_left: Optional[str] = None
    hold: float = 2.0


@dataclass
class Plan:
    steps: list = field(default_factory=list)
    loop: bool = False
    # Non-None means the legs are running a continuous gait, so the bridge also
    # drives the shared /gait/phase clock that keeps the two legs antiphase.
    gait: Optional[str] = None
    support: str = FULL
    note: str = ""


def _gait(name: str, note: str = "") -> Plan:
    return Plan(
        steps=[Step(leg_right=name, leg_left=name, arm_right="home", arm_left="home", hold=0.0)],
        loop=False,
        gait=name,
        support=FULL if not note else APPROX,
        note=note,
    )


def _arms(right=None, left=None, hold=2.4, support=FULL, note="", legs=None) -> Plan:
    lr = ll = None
    if legs:
        lr = ll = legs
    return Plan(
        steps=[Step(arm_right=right, arm_left=left, leg_right=lr, leg_left=ll, hold=hold)],
        support=support,
        note=note,
    )


def _legs(right=None, left=None, hold=2.4, support=FULL, note="", arms=None) -> Plan:
    ar = al = None
    if arms:
        ar = al = arms
    return Plan(
        steps=[Step(leg_right=right, leg_left=left, arm_right=ar, arm_left=al, hold=hold)],
        support=support,
        note=note,
    )


def _cycle(steps, support=FULL, note="") -> Plan:
    return Plan(steps=steps, loop=True, support=support, note=note)


def _unsupported(note: str) -> Plan:
    """Hold position and explain. Better than mapping a head-shake onto an arm."""
    return Plan(steps=[], support=NONE, note=note)


HOME = Plan(
    steps=[Step(arm_right="home", arm_left="home", leg_right="stand", leg_left="stand", hold=1.2)],
    support=FULL,
)

# ---------------------------------------------------------------------------
# The table. Ids are exactly those in frontend/src/motions.js.
# ---------------------------------------------------------------------------
MOTION_PLANS = {
    # ---- locomotion -------------------------------------------------------
    "walk_forward":    _gait("walk_forward"),
    "walk_backward":   _gait("walk_backward"),
    "run":             _gait("run"),
    "march_in_place":  _gait("march_in_place"),
    # A real pivot needs hip yaw driven against ground friction; these nodes
    # only expose a lateral step, so a turn plays as a step out on the inside
    # leg. Recognisable, not correct.
    "turn_left":       _legs(left="step_out", right="stand", support=APPROX,
                             note="no hip-yaw pivot on hardware — plays as a left step-out"),
    "turn_right":      _legs(right="step_out", left="stand", support=APPROX,
                             note="no hip-yaw pivot on hardware — plays as a right step-out"),
    "side_step_left":  _legs(left="step_out", right="stand"),
    "side_step_right": _legs(right="step_out", left="stand"),
    "spin":            Plan(steps=[Step(leg_right="march_in_place", leg_left="march_in_place", hold=3.0)],
                            gait="march_in_place", support=APPROX,
                            note="no hip-yaw pivot on hardware — plays as marching on the spot"),

    # ---- posture ----------------------------------------------------------
    "stand":           HOME,
    "squat":           _legs("squat", "squat", hold=2.6),
    "squat_reps":      _cycle([
                           Step(leg_right="squat", leg_left="squat", hold=1.4),
                           Step(leg_right="stand", leg_left="stand", hold=1.2),
                       ]),
    "crouch":          _legs("crouch", "crouch", hold=2.4),
    "sit_down":        _legs("sit_down", "sit_down", hold=2.4),
    "stand_up":        _legs("stand_up", "stand_up", hold=2.2),
    "lie_down":        _unsupported("no prone pose on hardware — a fall from standing is not a lie-down"),
    "balance_one_leg": Plan(steps=[Step(leg_right="balance_lift", leg_left="stand",
                                        arm_right="t_pose", arm_left="t_pose", hold=4.0)]),
    "lean_forward":    _unsupported("no waist joint on these nodes — nothing to lean with"),
    "t_pose":          _arms("t_pose", "t_pose", hold=2.5, legs="stand"),

    # ---- social -----------------------------------------------------------
    "wave_hi":         _arms(right="wave_hi", hold=2.8),
    "wave_hello":      _arms(right="wave_hello", hold=2.8),
    "wave_goodbye":    _arms(right="wave_goodbye", hold=3.0),
    "handshake":       _arms(right="handshake", hold=3.4),
    "high_five":       _arms(right="high_five", hold=2.0),
    "bow":             _legs("crouch", "crouch", hold=2.6, support=APPROX, arms="home",
                             note="no waist joint — plays as a shallow crouch"),
    "salute":          _arms(right="salute", hold=2.2),
    "clap":            _arms("clap", "clap", hold=2.8),
    "thumbs_up":       _arms(right="thumbs_up", hold=2.0),
    "celebrate":       _arms("high_five", "high_five", hold=2.6, support=APPROX,
                             note="plays as both arms thrown up"),
    "shrug":           _arms("offer_hand", "offer_hand", hold=2.0, support=APPROX,
                             note="no shoulder-lift joint — plays as open palms"),
    "cross_arms":      _unsupported("crossing the arms needs a self-collision-safe path these nodes don't plan"),
    "hands_on_hips":   _unsupported("no hip-contact pose in the arm gesture set"),
    "thinking_pose":   _arms(right="salute", hold=3.0, support=APPROX,
                             note="hand-to-brow is the closest pose to hand-to-chin"),
    "hug":             _arms("reach_forward", "reach_forward", hold=2.8, support=APPROX,
                             note="opens both arms; there is no closing embrace"),
    "dance":           _cycle([
                           Step(arm_right="t_pose", arm_left="home", leg_right="stand", leg_left="stand", hold=0.9),
                           Step(arm_right="home", arm_left="t_pose", hold=0.9),
                           Step(arm_right="high_five", arm_left="high_five", hold=1.0),
                           Step(arm_right="home", arm_left="home", hold=0.8),
                       ], support=APPROX, note="an arm groove, not the simulator's full-body dance"),

    # ---- manipulation -----------------------------------------------------
    "point_forward":   _arms(right="point_forward", hold=2.2),
    "point_left":      _arms(left="point_forward", hold=2.2),
    "point_right":     _arms(right="point_forward", hold=2.2),
    "reach_forward":   _arms("reach_forward", "reach_forward", hold=2.4),
    "pick_up":         Plan(steps=[Step(arm_right="pick_up", leg_right="crouch", leg_left="crouch", hold=3.6),
                                   Step(leg_right="stand", leg_left="stand", hold=1.2)]),
    "place_down":      Plan(steps=[Step(arm_right="place_down", leg_right="crouch", leg_left="crouch", hold=3.2),
                                   Step(leg_right="stand", leg_left="stand", hold=1.2)]),
    "offer_hand":      _arms(right="offer_hand", hold=2.4),

    # ---- head -------------------------------------------------------------
    # These nodes drive arms and legs only. The bridge still republishes the
    # motion on /head/command so a neck node can be dropped in later without
    # touching this file.
    "nod_yes":         _unsupported("head motion — no neck node running"),
    "shake_no":        _unsupported("head motion — no neck node running"),
    "tilt_head":       _unsupported("head motion — no neck node running"),
    "look_around":     _unsupported("head motion — no neck node running"),

    # ---- exercise ---------------------------------------------------------
    "push_up":         _unsupported("prone press-up needs a floor-contact plan these nodes don't have"),
    "jumping_jack":    _cycle([
                           Step(arm_right="t_pose", arm_left="t_pose",
                                leg_right="step_out", leg_left="step_out", hold=0.9),
                           Step(arm_right="home", arm_left="home",
                                leg_right="stand", leg_left="stand", hold=0.8),
                       ], support=APPROX, note="step-out instead of a true hop"),
    "jump":            Plan(steps=[Step(leg_right="squat", leg_left="squat", hold=0.6),
                                   Step(leg_right="stand", leg_left="stand", hold=0.8)],
                            support=APPROX, note="a crouch-and-rise; no ballistic launch"),
    "kick_right":      _legs(right="kick", left="stand", hold=2.0),
    "kick_left":       _legs(left="kick", right="stand", hold=2.0),
    "stretch":         _arms("t_pose", "t_pose", hold=3.4, support=APPROX,
                             note="arms out; no overhead reach or back arch"),
    "warmup":          _cycle([
                           Step(arm_right="t_pose", arm_left="home", hold=1.0),
                           Step(arm_right="home", arm_left="t_pose", hold=1.0),
                       ], support=APPROX, note="arm swing without the torso twist"),
}

# Names the model or the dashboard may send for "stop".
STOP_ALIASES = {"stop", "stop_motion", "halt", "cancel", "idle", "home", "stand"}

HEAD_MOTIONS = {"nod_yes", "shake_no", "tilt_head", "look_around"}


def plan_for(motion: str) -> Optional[Plan]:
    """Plan for a motion id, or None if the id is not in the catalogue."""
    if not motion:
        return None
    key = motion.strip().lower().replace("-", "_").replace(" ", "_")
    if key in STOP_ALIASES:
        return HOME
    return MOTION_PLANS.get(key)


def _validate():
    """Fail at import if the table names a command the limb nodes don't accept.

    A mapping table is exactly the kind of thing that rots silently: a gesture
    gets renamed in `arm_right.py`, and the only symptom on the robot is one
    motion quietly doing nothing.
    """
    bad = []
    for name, plan in MOTION_PLANS.items():
        if plan.gait and plan.gait not in LEG_GAITS:
            bad.append(f"{name}: gait {plan.gait!r}")
        for step in plan.steps:
            for field_name, vocab in (("arm_right", ARM_COMMANDS), ("arm_left", ARM_COMMANDS),
                                      ("leg_right", LEG_COMMANDS), ("leg_left", LEG_COMMANDS)):
                value = getattr(step, field_name)
                if value is not None and value not in vocab:
                    bad.append(f"{name}: {field_name}={value!r}")
    if bad:
        raise ValueError("motion_map references unknown limb commands: " + "; ".join(bad))


_validate()


def summary() -> str:
    counts = {FULL: 0, APPROX: 0, NONE: 0}
    for plan in MOTION_PLANS.values():
        counts[plan.support] += 1
    return (f"{len(MOTION_PLANS)} motions mapped — "
            f"{counts[FULL]} full, {counts[APPROX]} approximate, {counts[NONE]} unsupported")
