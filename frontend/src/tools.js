// ============================================================
// Tool (function) declarations for the voice brain.
//
// Written in the Gemini uppercase-type dialect and converted once per brain:
// main.js turns them into Ultravox temporaryTools and into OpenAI-style
// function specs for the NVIDIA fallback. One canonical shape means both
// brains, the dashboard and the simulator read from the same definitions.
//
// Three families:
//   FACE   set_expression                      → the LED face
//   BODY   perform_motion / stop_motion        → the full humanoid (simulation)
//   MEMORY remember_person / remember_fact / forget_person
// plus execute_task / execute_robot_action, which keep the dashboard's task
// list and world model meaningful.
//
// This is a pure-simulation build. The physical ESP32 servo arm is gone —
// perform_motion already covers every gesture it could do, with a whole body
// behind it instead of one limb.
// ============================================================

import { MOTION_IDS, MOTIONS } from "./motions.js";

// Only the LOOPING motions need explaining; the rest are self-describing from
// their ids (walk_forward, push_up, handshake). Spelling out all 52
// descriptions here cost ~1000 tokens per turn and, combined with the same
// list in the system prompt, pushed a small model far enough off-target that
// it started inventing topics the user never mentioned.
const LOOPING = MOTIONS.filter((m) => m.loop).map((m) => m.id).join(", ");

export function buildTools() {
  return [
    {
      functionDeclarations: [
        // ---------------- FACE ----------------
        {
          name: "set_expression",
          description:
            "Set your on-screen LED face to match your current emotion. Call it whenever your " +
            "mood shifts — happy when greeting, curious when asking a question, surprised at " +
            "something unexpected, thinking while working a problem, sad for bad news. Your " +
            "mouth already lip-syncs on its own; this sets the emotion of your eyes and smile.",
          parameters: {
            type: "OBJECT",
            properties: {
              emotion: {
                type: "STRING",
                enum: [
                  "neutral", "happy", "excited", "curious",
                  "thinking", "surprised", "sad", "love", "sleepy",
                  "angry", "confused", "cheeky", "bored", "scared", "sassy",
                ],
              },
            },
            required: ["emotion"],
          },
        },

        // ---------------- BODY (whole humanoid) ----------------
        {
          name: "perform_motion",
          description:
            "Move your WHOLE BODY — legs, torso, arms and head together. This is how you walk, " +
            "turn, squat, sit, jump, shake hands, bow, clap, dance, do push-ups, kick, stretch " +
            "and balance. Call it whenever the moment calls for physical action, and keep " +
            "talking while it runs. The motion ids describe themselves. These ones LOOP until " +
            "you call stop_motion or start a different motion: " + LOOPING + ".",
          parameters: {
            type: "OBJECT",
            properties: {
              motion: { type: "STRING", enum: MOTION_IDS, description: "The motion to perform." },
            },
            required: ["motion"],
          },
        },
        {
          name: "stop_motion",
          description:
            "Stop the body motion that's currently running and settle back into a relaxed " +
            "standing idle. Call this when someone says stop, wait, or halt, when you have " +
            "walked far enough, or when a looping motion has gone on long enough.",
          parameters: { type: "OBJECT", properties: {} },
        },

        // ---------------- MEMORY ----------------
        {
          name: "remember_person",
          description:
            "Save the person currently in front of your camera under their name. Call this " +
            "IMMEDIATELY after a new person tells you their name, so you recognize them by " +
            "face forever after. Requires their face to be visible right now.",
          parameters: {
            type: "OBJECT",
            properties: {
              name: { type: "STRING", description: "The person's name as they said it." },
            },
            required: ["name"],
          },
        },
        {
          name: "remember_fact",
          description:
            "Quietly save one short personal fact about the person you're currently talking " +
            "to (their job, likes, plans, exams, projects, pets…). Call it whenever they share " +
            "something worth remembering — it becomes your memory of them for future visits.",
          parameters: {
            type: "OBJECT",
            properties: {
              fact: { type: "STRING", description: "One short sentence, e.g. \"Has a math exam tomorrow.\"" },
            },
            required: ["fact"],
          },
        },
        {
          name: "forget_person",
          description:
            "Permanently erase a person (face + name + memories) from your memory. Call only " +
            "when someone explicitly asks to be forgotten.",
          parameters: {
            type: "OBJECT",
            properties: {
              name: { type: "STRING", description: "Name of the person to forget." },
            },
            required: ["name"],
          },
        },

        // ---------------- WORK ----------------
        {
          name: "execute_task",
          description:
            "Open a high-level TASK with a real goal (fetch an object, deliver an item, inspect " +
            "a location, follow a person…). Not a stylized gesture — an objective you commit to " +
            "and work to complete. Chain perform_motion calls afterward to fulfill it.",
          parameters: {
            type: "OBJECT",
            properties: {
              task_type: {
                type: "STRING",
                enum: ["fetch", "deliver", "inspect", "follow", "greet", "patrol", "return_home", "wait"],
              },
              description: { type: "STRING", description: "One-line natural-language goal." },
              target_coordinates: {
                type: "OBJECT",
                description: "Optional WORLD-FRAME target in metres, origin at room centre.",
                properties: {
                  world_x: { type: "NUMBER" },
                  world_y: { type: "NUMBER" },
                },
              },
              priority: { type: "STRING", enum: ["low", "normal", "high"] },
            },
            required: ["task_type", "description"],
          },
        },
        {
          name: "execute_robot_action",
          description:
            "Fine-grained motor control referenced to what the camera sees. Coordinates are " +
            "CAMERA FRAME: x,y normalized 0-1 across the field of view, z = depth in metres " +
            "(0.0 = touching, up to ~2.0). Use for look_at, grasp, release, idle.",
          parameters: {
            type: "OBJECT",
            properties: {
              action_type: { type: "STRING", enum: ["look_at", "grasp", "release", "idle"] },
              target_coordinates: {
                type: "OBJECT",
                properties: {
                  x: { type: "NUMBER", description: "Camera-frame horizontal, 0.0 left -> 1.0 right." },
                  y: { type: "NUMBER", description: "Camera-frame vertical, 0.0 top -> 1.0 bottom." },
                  z: { type: "NUMBER", description: "Depth in metres, 0.0 (touching) -> 2.0 (far)." },
                },
                required: ["x", "y", "z"],
              },
              parameters: {
                type: "OBJECT",
                properties: {
                  speed: { type: "NUMBER", description: "0.1 -> 1.0" },
                  grip_force: { type: "NUMBER", description: "0.0 -> 1.0, grasp only" },
                },
              },
            },
            required: ["action_type", "target_coordinates"],
          },
        },
      ],
    },
  ];
}
