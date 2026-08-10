// ============================================================
// Automatic expression inference.
//
// The robot's face should react to what it is SAYING, not wait to be asked.
// Relying on the model to call set_expression meant the face sat neutral
// through a whole cheerful sentence, and nobody should have to say
// "make a happy expression" to a robot.
//
// So: every reply is scored here and the face follows automatically.
// set_expression still exists and still wins — an explicit call from the model
// overrides inference for a few seconds (see EXPLICIT_HOLD_MS in main.js) —
// but it is now a nudge on top of a face that is already alive.
//
// Deliberately a keyword/punctuation heuristic rather than a model call: it has
// to resolve in the same frame the words start being spoken, and a network
// round trip for "is this sentence happy" would land after the sentence ended.
// ============================================================

/**
 * Ordered rules. First match wins, so the specific and strongly-signalled
 * emotions are listed before the broad ones.
 */
const RULES = [
  // --- strong, unambiguous signals first ---
  { e: "love", re: /\b(love you|i love|adorable|sweetheart|so cute|aww+|my favou?rite person)\b|❤|🥰|😍/i },
  { e: "excited", re: /\b(amazing|awesome|incredible|fantastic|brilliant|so cool|can'?t wait|let'?s go|woo+|yay+|epic|legendary)\b|!{2,}/i },
  { e: "surprised", re: /\b(whoa+|woah+|wow+|no way|really\?|seriously\?|oh my|unbelievable|didn'?t expect|what\?!)\b/i },
  { e: "sad", re: /\b(sorry to hear|so sorry|that'?s sad|unfortunately|sadly|i'?m sad|that'?s a shame|too bad|heartbreaking|condolences)\b/i },
  { e: "scared", re: /\b(careful|watch out|look out|danger|stop!|that'?s not safe|be careful|scary|terrifying|yikes)\b/i },
  { e: "angry", re: /\b(that'?s not okay|unacceptable|don'?t do that|stop it|how dare|furious|outrageous)\b/i },
  { e: "sleepy", re: /\b(sleepy|tired|yawn|good night|nap|exhausted|going to sleep|so late)\b/i },
  { e: "bored", re: /\b(boring|bored|nothing to do|meh\b|whatever\b|dull)\b/i },
  { e: "sassy", re: /\b(obviously|told you|as if\b|sure you did|nice try|bold of you|cheeky)\b/i },
  { e: "cheeky", re: /\b(haha+|hehe+|lol\b|just kidding|kidding|joking|gotcha|sneaky|hah\b)\b|😜|😏/i },
  { e: "confused", re: /\b(i'?m not sure|not sure what|confused|didn'?t catch|didn'?t quite|come again|what do you mean|hmm\?|no idea)\b/i },
  { e: "thinking", re: /\b(let me think|thinking|hold on|one sec|just a moment|working it out|let me check|hmm+)\b/i },

  // --- warm / positive ---
  { e: "happy", re: /\b(hey there|hey!|hi there|hello there|nice to meet|great to meet|good (morning|afternoon|evening)|welcome|thanks|thank you|glad|happy|lovely|nice one|well done|congrats|congratulations|good job|pleasure)\b|😊|😄|👋/i },

  // --- questions read as curiosity, but only genuine ones ---
  { e: "curious", re: /\b(what|who|where|when|why|how|which|tell me about|show me|can you tell)\b[^.!?]*\?/i },
];

/** Anything shorter than this is too weak a signal to move the face. */
const MIN_LEN = 3;

/**
 * Infer an expression from a line of speech.
 * @param {string} text
 * @returns {string|null} an expression id, or null to leave the face alone
 */
export function inferExpression(text) {
  const t = String(text || "").trim();
  if (t.length < MIN_LEN) return null;

  for (const rule of RULES) {
    if (rule.re.test(t)) return rule.e;
  }

  // No keyword hit. Fall back to punctuation, which still carries real tone:
  // an exclamation is upbeat, a question is inquisitive, a statement is calm.
  if (/!\s*$/.test(t)) return "happy";
  if (/\?\s*$/.test(t)) return "curious";

  // A long, plain statement settles the face rather than leaving it stuck on
  // whatever the previous excited line set.
  return t.length > 40 ? "neutral" : null;
}

/**
 * What the robot should look like while LISTENING to a given user line.
 * Narrower on purpose: the face shouldn't mirror the user's every mood, it
 * should look engaged.
 */
export function inferListeningExpression(text) {
  const t = String(text || "").trim();
  if (t.length < MIN_LEN) return null;
  if (/\b(hi|hey|hello|good (morning|afternoon|evening))\b/i.test(t)) return "happy";
  if (/\?\s*$/.test(t)) return "curious";
  if (/\b(walk|run|dance|jump|squat|push.?up|kick|spin|sit|stand)\b/i.test(t)) return "excited";
  return null;
}
