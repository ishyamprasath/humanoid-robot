// ============================================================
// Humanoid motion catalogue — the single source of truth.
//
// The tool schema the model sees, the control dashboard's test grid, and the
// simulator's animation table are all generated from this list. Adding a
// motion here is the only edit needed to make it callable by voice, clickable
// in the dashboard, and animated in the sim.
//
// `loop: true`  — runs until another motion replaces it or stop_motion fires.
// `duration`    — milliseconds for a one-shot; ignored when loop is true.
// `locomotive`  — moves the root through the world (affects the floor grid).
// ============================================================

export const MOTION_CATEGORIES = [
  { id: "locomotion", label: "Locomotion" },
  { id: "posture",    label: "Posture & Balance" },
  { id: "social",     label: "Social & Gestures" },
  { id: "manipulate", label: "Manipulation" },
  { id: "head",       label: "Head" },
  { id: "exercise",   label: "Exercise & Fun" },
];

export const MOTIONS = [
  // ---------------- Locomotion ----------------
  { id: "walk_forward",   label: "Walk Forward",   emoji: "🚶", cat: "locomotion", loop: true,  locomotive: true,  desc: "Walk straight ahead with a natural gait until told to stop." },
  { id: "walk_backward",  label: "Walk Backward",  emoji: "🔙", cat: "locomotion", loop: true,  locomotive: true,  desc: "Step backwards carefully, shorter strides." },
  { id: "run",            label: "Run",            emoji: "🏃", cat: "locomotion", loop: true,  locomotive: true,  desc: "Run forward — longer strides, flight phase, bigger arm swing." },
  { id: "march_in_place", label: "March in Place", emoji: "🥁", cat: "locomotion", loop: true,  locomotive: false, desc: "Lift the knees high on the spot without travelling." },
  { id: "turn_left",      label: "Turn Left",      emoji: "↩️", cat: "locomotion", duration: 2200, locomotive: true, desc: "Pivot 90 degrees to the left with small shuffle steps." },
  { id: "turn_right",     label: "Turn Right",     emoji: "↪️", cat: "locomotion", duration: 2200, locomotive: true, desc: "Pivot 90 degrees to the right with small shuffle steps." },
  { id: "side_step_left", label: "Side-step Left", emoji: "⬅️", cat: "locomotion", duration: 2000, locomotive: true, desc: "Shuffle sideways to the left, feet apart then together." },
  { id: "side_step_right",label: "Side-step Right",emoji: "➡️", cat: "locomotion", duration: 2000, locomotive: true, desc: "Shuffle sideways to the right, feet apart then together." },
  { id: "spin",           label: "Spin Around",    emoji: "🔄", cat: "locomotion", duration: 3000, locomotive: true, desc: "Turn a full 360 degrees on the spot to show yourself off." },

  // ---------------- Posture & balance ----------------
  { id: "stand",          label: "Stand / Idle",   emoji: "🧍", cat: "posture", duration: 900,  desc: "Return to a relaxed upright standing pose. The default rest state." },
  { id: "squat",          label: "Squat (hold)",   emoji: "🏋️", cat: "posture", duration: 2600, desc: "Drop into a deep squat, hold it, then rise back up." },
  { id: "squat_reps",     label: "Squat Reps",     emoji: "🔁", cat: "exercise", loop: true,     desc: "Repeated squats at exercise tempo until told to stop." },
  { id: "crouch",         label: "Crouch",         emoji: "🦆", cat: "posture", duration: 2400, desc: "Crouch low to look at something near the floor, then stand." },
  { id: "sit_down",       label: "Sit Down",       emoji: "🪑", cat: "posture", duration: 2400, desc: "Lower into a seated pose and stay there." },
  { id: "stand_up",       label: "Stand Up",       emoji: "⬆️", cat: "posture", duration: 2200, desc: "Rise from sitting or lying back to standing." },
  { id: "lie_down",       label: "Lie Down",       emoji: "🛏️", cat: "posture", duration: 3000, desc: "Lower all the way down onto the back and rest there." },
  { id: "balance_one_leg",label: "Balance on One Leg", emoji: "🦩", cat: "posture", duration: 4000, desc: "Lift one leg and balance with arms out, wobbling slightly." },
  { id: "lean_forward",   label: "Lean Forward",   emoji: "🫱", cat: "posture", duration: 2000, desc: "Lean in from the hips to look closer at something." },
  { id: "t_pose",         label: "T-Pose",         emoji: "✝️", cat: "posture", duration: 2500, desc: "Hold the calibration T-pose with both arms straight out." },

  // ---------------- Social & gestures ----------------
  { id: "wave_hi",        label: "Wave Hi (Custom)",emoji: "👋", cat: "social", loop: true, desc: "Custom 3-motor wave matching the physical script." },
  { id: "wave_hello",     label: "Wave Hello",     emoji: "👋", cat: "social", duration: 2600, desc: "Raise the right arm and wave hello. Use when greeting someone." },
  { id: "wave_goodbye",   label: "Wave Goodbye",   emoji: "🫡", cat: "social", duration: 2600, desc: "A slower, higher wave for saying goodbye." },
  { id: "handshake",      label: "Handshake",      emoji: "🤝", cat: "social", duration: 3000, desc: "Extend the right hand forward and shake it up and down to greet someone properly." },
  { id: "high_five",      label: "High Five",      emoji: "🙌", cat: "social", duration: 2000, desc: "Throw the right hand up flat for a high five." },
  { id: "bow",            label: "Bow",            emoji: "🙇", cat: "social", duration: 2600, desc: "Bend forward at the waist in a respectful bow. Use for thanks or a formal greeting." },
  { id: "salute",         label: "Salute",         emoji: "🫡", cat: "social", duration: 2200, desc: "Snap the right hand to the brow in a crisp salute." },
  { id: "clap",           label: "Clap",           emoji: "👏", cat: "social", duration: 2800, desc: "Applaud with both hands. Use when impressed or celebrating." },
  { id: "thumbs_up",      label: "Thumbs Up",      emoji: "👍", cat: "social", duration: 2000, desc: "Raise a thumbs up to approve or agree enthusiastically." },
  { id: "celebrate",      label: "Celebrate",      emoji: "🎉", cat: "social", duration: 3000, desc: "Both arms up in a victory cheer with a little bounce." },
  { id: "shrug",          label: "Shrug",          emoji: "🤷", cat: "social", duration: 2000, desc: "Shrug the shoulders with palms up — 'I don't know'." },
  { id: "cross_arms",     label: "Cross Arms",     emoji: "🙅", cat: "social", duration: 2600, desc: "Fold both arms across the chest and hold." },
  { id: "hands_on_hips",  label: "Hands on Hips",  emoji: "🦸", cat: "social", duration: 2600, desc: "Plant both hands on the hips in a confident hero stance." },
  { id: "thinking_pose",  label: "Thinking Pose",  emoji: "🤔", cat: "social", duration: 3000, desc: "Hand to the chin, head tilted, while working something out." },
  { id: "hug",            label: "Hug",            emoji: "🫂", cat: "social", duration: 2800, desc: "Open both arms wide then close them in a warm hug." },
  { id: "dance",          label: "Dance",          emoji: "💃", cat: "social", loop: true,     desc: "A groovy full-body dance — hips, arms and head. Loops until stopped." },

  // ---------------- Manipulation ----------------
  { id: "point_forward",  label: "Point Forward",  emoji: "👉", cat: "manipulate", duration: 2200, desc: "Point straight ahead at something in front of you." },
  { id: "point_left",     label: "Point Left",     emoji: "👈", cat: "manipulate", duration: 2200, desc: "Point to your left." },
  { id: "point_right",    label: "Point Right",    emoji: "👉", cat: "manipulate", duration: 2200, desc: "Point to your right." },
  { id: "reach_forward",  label: "Reach Forward",  emoji: "🫳", cat: "manipulate", duration: 2400, desc: "Extend both arms forward to reach for something." },
  { id: "pick_up",        label: "Pick Up Object", emoji: "🤏", cat: "manipulate", duration: 3600, desc: "Bend down, close the hand around an object, and lift it back up." },
  { id: "place_down",     label: "Place Object Down", emoji: "📦", cat: "manipulate", duration: 3200, desc: "Lower a held object to the floor and release it." },
  { id: "offer_hand",     label: "Offer Hand",     emoji: "🤲", cat: "manipulate", duration: 2400, desc: "Hold an open palm out to offer or receive something." },

  // ---------------- Head ----------------
  { id: "nod_yes",        label: "Nod Yes",        emoji: "✅", cat: "head", duration: 1800, desc: "Nod the head up and down to agree." },
  { id: "shake_no",       label: "Shake No",       emoji: "❌", cat: "head", duration: 1800, desc: "Shake the head side to side to disagree." },
  { id: "tilt_head",      label: "Tilt Head",      emoji: "🫤", cat: "head", duration: 2000, desc: "Tilt the head to one side, curious or puzzled." },
  { id: "look_around",    label: "Look Around",    emoji: "👀", cat: "head", duration: 3600, desc: "Sweep the head left and right, scanning the room." },

  // ---------------- Exercise & fun ----------------
  { id: "push_up",        label: "Push-ups",       emoji: "💪", cat: "exercise", loop: true, desc: "Drop to the floor and do push-ups until told to stop." },
  { id: "jumping_jack",   label: "Jumping Jacks",  emoji: "🤸", cat: "exercise", loop: true, desc: "Jumping jacks — arms and legs out and in. Loops until stopped." },
  { id: "jump",           label: "Jump",           emoji: "⬆️", cat: "exercise", duration: 1400, desc: "Crouch and spring straight up into a single jump." },
  { id: "kick_right",     label: "Kick (Right)",   emoji: "🦵", cat: "exercise", duration: 2000, desc: "Snap a front kick with the right leg, then recover." },
  { id: "kick_left",      label: "Kick (Left)",    emoji: "🦵", cat: "exercise", duration: 2000, desc: "Snap a front kick with the left leg, then recover." },
  { id: "stretch",        label: "Stretch",        emoji: "🙆", cat: "exercise", duration: 3400, desc: "A slow full-body stretch — arms overhead, back arched, like waking up." },
  { id: "warmup",         label: "Warm-up Twist",  emoji: "🌀", cat: "exercise", loop: true, desc: "Torso twists side to side with the arms swinging, a warm-up loop." },
];

export const MOTION_IDS = MOTIONS.map((m) => m.id);
export const MOTION_BY_ID = Object.fromEntries(MOTIONS.map((m) => [m.id, m]));

// Spoken language rarely lands exactly on an enum value. These are checked
// before we reject a motion name, so "walk"/"go forward"/"start walking" all
// resolve rather than coming back as an error the model has to recover from.
const ALIASES = {
  walk: "walk_forward", go: "walk_forward", forward: "walk_forward",
  go_forward: "walk_forward", start_walking: "walk_forward", walking: "walk_forward",
  back: "walk_backward", backward: "walk_backward", reverse: "walk_backward",
  jog: "run", sprint: "run", running: "run",
  march: "march_in_place", marching: "march_in_place",
  left: "turn_left", turnleft: "turn_left", rotate_left: "turn_left",
  right: "turn_right", turnright: "turn_right", rotate_right: "turn_right",
  strafe_left: "side_step_left", strafe_right: "side_step_right",
  rotate: "spin", turn_around: "spin", spin_around: "spin", show_off: "spin",
  idle: "stand", stop: "stand", rest: "stand", neutral: "stand", home: "stand",
  sit: "sit_down", seated: "sit_down",
  get_up: "stand_up", rise: "stand_up",
  lay_down: "lie_down", rest_down: "lie_down",
  one_leg: "balance_one_leg", flamingo: "balance_one_leg",
  lean: "lean_forward", inspect: "lean_forward",
  tpose: "t_pose", calibrate: "t_pose",
  hi: "wave_hello", hello: "wave_hello", hey: "wave_hello", wave: "wave_hello", greet: "wave_hello",
  bye: "wave_goodbye", goodbye: "wave_goodbye", farewell: "wave_goodbye",
  shake_hands: "handshake", shakehand: "handshake", hand_shake: "handshake",
  highfive: "high_five", five: "high_five",
  bowing: "bow", thanks: "bow", namaste: "bow",
  saluting: "salute",
  applaud: "clap", clapping: "clap", applause: "clap",
  thumbsup: "thumbs_up", like: "thumbs_up", approve: "thumbs_up", ok: "thumbs_up",
  cheer: "celebrate", victory: "celebrate", yay: "celebrate", hooray: "celebrate",
  dunno: "shrug", shrugging: "shrug",
  arms_crossed: "cross_arms", fold_arms: "cross_arms",
  hero: "hands_on_hips", superhero: "hands_on_hips", power_pose: "hands_on_hips",
  think: "thinking_pose", thinking: "thinking_pose", ponder: "thinking_pose",
  hugging: "hug", embrace: "hug",
  dancing: "dance", groove: "dance", party: "dance",
  point: "point_forward", pointing: "point_forward",
  reach: "reach_forward", extend_arms: "reach_forward",
  pickup: "pick_up", grab: "pick_up", lift: "pick_up", pick: "pick_up",
  put_down: "place_down", drop: "place_down", release: "place_down",
  open_hand: "offer_hand", give: "offer_hand", take: "offer_hand",
  yes: "nod_yes", nod: "nod_yes", agree: "nod_yes",
  no: "shake_no", shake_head: "shake_no", disagree: "shake_no",
  tilt: "tilt_head", head_tilt: "tilt_head", confused: "tilt_head",
  scan: "look_around", search: "look_around", look: "look_around",
  pushup: "push_up", pushups: "push_up", push_ups: "push_up",
  jumpingjack: "jumping_jack", jumping_jacks: "jumping_jack", jacks: "jumping_jack",
  hop: "jump", leap: "jump",
  kick: "kick_right",
  stretching: "stretch", yawn: "stretch", wake_up: "stretch",
  twist: "warmup", warm_up: "warmup", exercise: "warmup",
  squats: "squat_reps",
};

/** Normalise a spoken/typed motion name to a catalogue id, or "" if unknown. */
export function normalizeMotion(raw) {
  const key = String(raw || "").trim().toLowerCase()
    .replace(/[\s-]+/g, "_")
    .replace(/[^a-z0-9_]/g, "");
  if (!key) return "";
  if (MOTION_BY_ID[key]) return key;
  if (ALIASES[key]) return ALIASES[key];
  // "walk_forward_now" / "do_a_squat" — fall back to a containment match so a
  // chatty model doesn't get a hard error on an otherwise obvious motion.
  const hit = MOTION_IDS.find((id) => key.includes(id));
  if (hit) return hit;
  const alias = Object.keys(ALIASES).find((a) => key === `do_${a}` || key === `${a}_motion`);
  return alias ? ALIASES[alias] : "";
}

/** Compact "id — description" listing injected into the system prompt. */
export function motionPromptList() {
  return MOTION_CATEGORIES.map((c) => {
    const rows = MOTIONS.filter((m) => m.cat === c.id)
      .map((m) => `  · ${m.id}${m.loop ? " (loops)" : ""} — ${m.desc}`)
      .join("\n");
    return rows ? `${c.label}:\n${rows}` : "";
  }).filter(Boolean).join("\n");
}
