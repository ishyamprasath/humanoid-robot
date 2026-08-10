# Gemini Nano Banana — Image Prompts

**Proposal A: Cognitive Edge Intelligence Device (SKI Seed Grant)**

Replacement figures for `SKI_SeedGrant_A_Cognitive_Edge_Device_AIML.docx`.

The device is a **fixed cognitive edge device with a display face**. No arms, no hands, no legs, no walking, no humanoid torso.

Every prompt below is **self-contained** — style and negative are already inside it. Copy one block, paste, generate. Nothing to assemble.

> **As built.** All eight images were generated and seven are placed in
> `SKI_SeedGrant_A_Cognitive_Edge_Device_AIML.docx`. The knowledge base figure moved
> into §6.1 where the novelty is described, which renumbered the ones after it. Final
> numbering in the document:
>
> | Prompt below | Figure in the document | Section |
> |---|---|---|
> | Figure 1 design study | **Figure 1** | 3. Design Approach |
> | Figure 2 hardware map | **Figure 2** | 4. Hardware and Features |
> | Figure 3 elevations | **Figure 3** | 5. Mechanical Layout |
> | Figure 7 knowledge base | **Figure 4** | 6.1 Novelties |
> | Figure 4 software layout | **Figure 5** | 6. Software |
> | Figure 5 architecture | **Figure 6** | 7. System Architecture |
> | Figure 6 three phase plan | **Figure 7** | 8. Technology Stack |
> | Figure 8 expression sheet | *not placed* — kept out to hold the document at 7 pages | — |

---

## 0. Device concept — read once before generating

| Part | Description |
|---|---|
| **Display face** | 7-inch landscape LCD behind a rounded-rectangle bezel. Shows an animated face: two soft glowing orange eyes and a thin smile arc. This *is* the face — no sculpted eyes, no mouth, no jaw. |
| **Sensor strip** | Slim recessed bar directly above the display: two stereo camera lenses, a 6-mic circular array, a small status LED. |
| **Body shell** | Compact vertical enclosure, about the size of a small smart speaker with a screen. Rounded edges, matte white, grey structural seams, one orange accent stripe. |
| **Compute bay** | Removable tray in the lower body holding the Jetson Orin Nano board + NVMe drive. Visible pull handle and vent slots. |
| **Audio** | Perforated speaker grille panel on the lower front. |
| **Base** | Weighted trapezoidal pedestal with a rear cable exit. Sits on a desk or reception counter. |
| **Mounting** | Flat bolt-pattern interface on the underside, so the unit can later be mounted on the bipedal platform (Proposal B). |

**Never in any image:** arms, hands, fingers, shoulders, legs, feet, humanoid chest, neck actuators, servo horns, gesture linkages, wheels.

**Palette used throughout:** white `#FFFFFF`, light grey `#D8D8D8`, charcoal outline `#3A3A3A`, accent orange `#F2A263`, background `#F7F7F5`.

---

## FIGURE 1 — Design study of the cognitive device

*Replaces the half-humanoid torso illustration. Aspect ratio 4:3 (2400 × 1792).*

```
STYLE: Clean flat vector technical illustration for an academic research proposal.
Thin uniform dark-charcoal outlines. Very light warm grey background (#F7F7F5).
Bodywork in white and light grey with soft flat cell-shading, no gradients.
Exactly one accent colour, warm orange (#F2A263), used sparingly on highlights and
the display face. All labels in UPPERCASE dark grey sans-serif, Helvetica or Inter
style, with thin straight leader lines. No photorealism, no drop shadows, no
reflections, no background scenery, no people. Generous white space. Crisp
textbook-diagram clarity. Landscape 4:3 composition.

SUBJECT: A three-quarter view industrial-design study of a compact desktop
COGNITIVE EDGE INTELLIGENCE DEVICE. It is a stationary tabletop appliance, roughly
the height of a small smart speaker with a screen, similar in category to a smart
display or a reception kiosk terminal. It has NO arms, NO hands and NO legs.

FORM, from top to bottom:
- A slim recessed SENSOR STRIP across the top: two small stereo camera lenses side
  by side, a circular six-microphone array, and one tiny status LED.
- Below it, a large rounded-rectangle 7-inch DISPLAY FACE filling most of the front
  panel. On the dark screen, render a friendly animated face made only of two soft
  glowing warm-orange oval eyes and a thin orange smile arc. Nothing else on screen.
- A matte white shell with light grey structural seams and a single thin orange
  accent stripe running down one side.
- A perforated SPEAKER GRILLE panel on the lower front.
- A REMOVABLE COMPUTE CORE drawn as a slide-out tray in the lower body, pulled
  slightly open to reveal a small circuit board and an NVMe drive inside, with a
  visible pull handle and cooling vent slots.
- A weighted trapezoidal BASE with a small rear cable exit.
- On the underside of the base, a flat bolt-pattern MOUNTING INTERFACE plate.

LABELS: thin leader lines running out to these UPPERCASE captions placed in the
surrounding white space:
"SENSOR STRIP, STEREO CAMERAS AND MIC ARRAY"
"SEVEN INCH DISPLAY FACE"
"SPEAKER GRILLE"
"REMOVABLE COMPUTE CORE"
"COOLING VENTS"
"STANDARD MOUNTING INTERFACE"

NEGATIVE: robotic arms, hands, fingers, shoulders, legs, feet, humanoid torso,
walking robot, android body, neck joints, servo horns, sculpted facial features,
physical eyeballs, mouth, teeth, gradients, photorealistic render, 3D studio
lighting, drop shadows, background scenery, people, watermark, signature, blurry
text, misspelled labels, extra limbs.
```

---

## FIGURE 2 — Hardware map of the six subsystems

*Replaces the map that included "GESTURE ARMS". Aspect ratio 3:4 portrait (1792 × 2400).*

```
STYLE: Clean flat vector technical illustration for an academic research proposal.
Thin uniform dark-charcoal outlines. Very light warm grey background (#F7F7F5).
Components in white, light grey and dark charcoal with soft flat cell-shading, no
gradients. Exactly one accent colour, warm orange (#F2A263), used sparingly on
connectors and active elements. All captions in UPPERCASE dark grey sans-serif,
Helvetica or Inter style. No photorealism, no drop shadows, no reflections, no
background scenery, no people. Generous white space. Crisp textbook-diagram
clarity. Portrait 3:4 composition.

SUBJECT: A HARDWARE MAP diagram. Six labelled component groups arranged around a
central connection hub, joined by thin right-angled grey connector lines. Show only
the components, not the assembled device body.

THE SIX GROUPS, each drawn as a small flat-vector component illustration with an
UPPERCASE caption directly beneath it:

1. "DISPLAY FACE" — a 7-inch landscape LCD panel in a thin bezel, its dark screen
   showing two glowing warm-orange oval eyes and a thin orange smile arc.
2. "VOICE AND AUDIO" — a circular six-microphone array board beside a round
   speaker driver.
3. "VISION" — two small square CSI camera modules forming a stereo pair.
4. "ONBOARD COMPUTING" — an NVIDIA Jetson developer kit style single-board
   computer seen from above, with a black finned heatsink and USB ports.
5. "MEMORY AND KNOWLEDGE STORE" — an M.2 NVMe solid state drive beside a small
   stacked-cylinder database icon with three orange link nodes.
6. "POWER AND CONNECTIVITY" — a rectangular battery pack wired to a small power
   distribution board with a wireless antenna module.

HUB: a small orange-and-grey connector block in the centre of the composition. All
six groups link into it with thin right-angled grey lines.

NEGATIVE: robotic arms, robot hands, fingers, gesture arm assemblies, servo motors,
servo horns, pan-tilt brackets, humanoid robot, legs, wheels, gradients,
photorealistic render, 3D studio lighting, drop shadows, background scenery, people,
watermark, signature, blurry text, misspelled labels.
```

---

## FIGURE 3 — Mechanical elevations

*Replaces the humanoid front/side/top orthographic drawing. Aspect ratio 16:9 (2752 × 1536).*

```
STYLE: Black-and-white orthographic engineering drawing in CAD blueprint style.
Pure white background. Thin uniform black outlines, dash-dot centrelines through
every view. No shading, no colour, no fill, no hatching. UPPERCASE technical
annotation labels in a clean sans-serif with thin straight leader lines. Textbook
mechanical drawing clarity. Landscape 16:9 sheet composition.

SUBJECT: Three orthographic views of a compact stationary desktop COGNITIVE EDGE
DEVICE, arranged left to right on one drawing sheet: FRONT ELEVATION, SIDE
ELEVATION, TOP VIEW. The device is a stationary appliance similar to a smart
display or kiosk terminal. It has NO arms, NO hands and NO legs.

FRONT ELEVATION, on the left: a rounded upright rectangular enclosure. At the top,
a slim recessed sensor strip containing two camera apertures and a circular
microphone array. In the centre, a large rounded-rectangle display face outline. In
the lower region, a perforated speaker grille area and a rectangular removable tray
outline with a handle. At the bottom, a wide trapezoidal base.

SIDE ELEVATION, in the centre: the same device in profile, showing the shallow
depth, the slight forward tilt of the display panel, the rear cable exit, the
vertical stack of the compute tray inside the body, and rear cooling vents.

TOP VIEW, on the right: looking straight down onto the sensor strip, showing the
two camera apertures and the six microphone positions arranged in a circle.

ANNOTATION: leader lines out to these UPPERCASE labels:
"SENSOR STRIP HOUSING"
"SEVEN INCH DISPLAY FACE"
"STEREO CAMERA PAIR"
"SIX MICROPHONE ARRAY"
"SPEAKER GRILLE"
"REMOVABLE COMPUTE CORE TRAY"
"THERMAL VENT PATH"
"POWER AND DATA ENTRY"
"STANDARD MOUNTING INTERFACE"

NEGATIVE: arms, hands, fingers, shoulders, legs, feet, humanoid torso, chest plate,
neck joints, servo horns, gesture linkages, colour, shading, gradients, cell
shading, photorealism, 3D render, drop shadows, background scenery, people,
watermark, signature, blurry text, misspelled labels.
```

---

## FIGURE 4 — Software layout, input to output

*Replaces the flow that ended in "ARM GESTURE". Aspect ratio 3:4 portrait (1792 × 2400).*

```
STYLE: Clean flat vector diagram for an academic research proposal. Simple thin
line icons in dark charcoal. Very light warm grey background (#F7F7F5). Thin grey
arrows. Exactly one accent colour, warm orange (#F2A263), used on the reasoning
core and on the knowledge base arrows. All captions in UPPERCASE dark grey
sans-serif, Helvetica or Inter style. No photorealism, no drop shadows, no
gradients, no background scenery, no people. Generous white space. Crisp
textbook-diagram clarity. Portrait 3:4 composition.

SUBJECT: A top-to-bottom flowchart of the software pipeline of a cognitive edge
device.

TOP ROW, two inputs side by side:
- A microphone line icon, captioned "VOICE INPUT"
- A camera line icon, captioned "CAMERA INPUT"

SECOND ROW, three perception blocks with arrows flowing down into them:
- A speech bubble containing text lines, captioned "SPEECH RECOGNITION"
- An eye inside focus brackets, captioned "VISION AND FACE IDENTITY"
- A neural network node graph, captioned "PERSISTENT MEMORY"

THIRD ROW, one central block with all three arrows converging into it:
- A microchip icon with a warm-orange square core, captioned
  "REASONING CORE ON EDGE DEVICE"

SIDE INPUTS feeding the reasoning core from left and right, drawn with warm-orange
arrows:
- A folded map with a location pin, captioned "SKCET MAPS INTELLIGENCE"
- An open book with a graduation cap, captioned "SKCET CURRICULUM INTELLIGENCE"

FOURTH ROW, one arrow down into a wide horizontal bar captioned "RESPONSE LAYER".

BOTTOM ROW, three outputs branching from the response layer:
- A rounded display panel whose dark screen shows two glowing warm-orange oval eyes
  and a thin smile arc, captioned "ANIMATED DISPLAY FACE"
- A speaker with sound waves, captioned "SPOKEN REPLY"
- A screen showing a small map route line and a short list, captioned
  "ON SCREEN MAP AND SYLLABUS CARD"

NEGATIVE: robotic arm icon, gesture icon, humanoid robot icon, robot with arms,
robot with legs, servo motors, mechanical claw, hands, fingers, gradients,
photorealistic render, 3D icons, drop shadows, background scenery, people,
watermark, signature, blurry text, misspelled labels.
```

---

## FIGURE 5 — System architecture

*Aspect ratio 4:3 (2400 × 1792).*

```
STYLE: Clean flat vector system diagram for an academic research proposal. Thin
uniform dark-charcoal outlines. Very light warm grey background (#F7F7F5). Hardware
drawn in white, light grey and dark charcoal with soft flat cell-shading, no
gradients. Exactly one accent colour, warm orange (#F2A263), used on the feedback
path and the display face. All captions in UPPERCASE dark grey sans-serif,
Helvetica or Inter style. Thin grey arrows between groups. No photorealism, no drop
shadows, no reflections, no background scenery, no people. Generous white space.
Crisp textbook-diagram clarity. Landscape 4:3 composition.

SUBJECT: A left-to-right system architecture diagram of a cognitive edge device.

LEFT GROUP: a laptop captioned "OPERATOR TERMINAL" above it, and a desktop monitor
captioned "REMOTE STATION" below it. Both bracket into a single outgoing line.

BETWEEN LEFT AND CENTRE: a Wi-Fi signal icon captioned "WI-FI LINK", with a grey
arrow continuing to the right.

CENTRE GROUP, captioned "ONBOARD COMPUTING" above it: an NVIDIA Jetson style
single-board computer with a finned heatsink, overlapping an M.2 NVMe drive and a
small microcontroller board.

RIGHT GROUP, captioned "SENSOR AND INTERACTION INTERFACE" above it: a stereo camera
pair, a circular six-microphone array bar, a round speaker driver, and a small
7-inch display panel whose dark screen shows two glowing warm-orange oval eyes and
a thin smile arc.

FEEDBACK PATH: a warm-orange arrow running underneath from the right group back to
the centre group, captioned "SENSOR FEEDBACK".

BOTTOM STRIP: a single horizontal chain of UPPERCASE words separated by grey
arrows, spanning the width of the image:
"QUESTION" arrow "PERCEPTION" arrow "RETRIEVAL" arrow "REASONING" arrow
"SPOKEN AND ON SCREEN RESPONSE"

NEGATIVE: robot body, robotic arms, hands, fingers, shoulders, legs, humanoid
torso, android, servo motors, gesture assemblies, gradients, photorealistic render,
3D studio lighting, drop shadows, background scenery, people, watermark, signature,
blurry text, misspelled labels.
```

---

## FIGURE 6 — Three-phase plan of work

*Replaces the timeline that ended with a cartoon humanoid. Aspect ratio 16:9 (2752 × 1536).*

```
STYLE: Clean flat vector timeline diagram for an academic research proposal. Flat
line-art icons in dark charcoal with warm orange (#F2A263) fill accents. Very light
warm grey background (#F7F7F5). Bold UPPERCASE headings in dark grey sans-serif,
Helvetica or Inter style, with small sentence-case captions under each icon. No
photorealism, no drop shadows, no gradients, no background scenery, no people.
Generous white space. Crisp textbook-diagram clarity. Landscape 16:9 composition.

SUBJECT: A horizontal three-phase project timeline. Three column groups separated
by thin vertical rules. Each column has a bold two-line UPPERCASE heading, a
horizontal rule beneath the heading, then a row of four flat line-art icons with
small sentence-case captions underneath. A long horizontal arrow runs across the
bottom of the whole image, fading from light blue on the left to warm orange on the
right.

COLUMN 1 heading: "PHASE 1" on the first line, "FOUNDATION" on the second.
Four icons with captions:
- A Jetson developer kit board — "Jetson developer kit board"
- A 7-inch display panel in a bezel — "Display face panel"
- A camera module — "Stereo camera pair"
- A rechargeable battery pack — "Power and enclosure"

COLUMN 2 heading: "PHASE 2" on the first line, "INTEGRATION" on the second.
Four icons with captions:
- An eye icon — "Computer vision processing"
- An audio waveform — "Speech recognition engine"
- An open book — "Language model on device"
- A display panel showing two glowing warm-orange oval eyes and a smile arc —
  "Animated display face"

COLUMN 3 heading: "PHASE 3" on the first line, "INTELLIGENCE AND DEPLOYMENT" on the
second. Four icons with captions:
- A folded map with a location pin — "SKCET maps intelligence"
- A graduation cap over a document — "Curriculum intelligence"
- A shield with a check mark — "Safety and ethics compliance"
- The complete stationary cognitive device standing on its weighted base, its
  screen showing two orange eyes and a smile arc — "Deployed cognitive device"

The final icon must be the stationary desktop device on its base. It must NOT be a
humanoid robot and must NOT have arms or legs.

NEGATIVE: humanoid robot, cartoon robot with arms, robot with legs, robot hands,
fingers, servo motors, gesture arms, mechanical claw, walking robot, gradients,
photorealistic render, 3D icons, drop shadows, background scenery, people,
watermark, signature, blurry text, misspelled labels.
```

---

## FIGURE 7 — SKCET knowledge base

*NEW. Section 6.1 calls this the novelty of the proposal and currently has no figure. Aspect ratio 4:3 (2400 × 1792).*

```
STYLE: Clean flat vector diagram for an academic research proposal. Thin uniform
dark-charcoal outlines and simple line icons. Very light warm grey background
(#F7F7F5). Panels in white with light grey fills. Exactly one accent colour, warm
orange (#F2A263), used on the route line, the arrows and the display face. All
headings and captions in UPPERCASE dark grey sans-serif, Helvetica or Inter style.
No photorealism, no drop shadows, no gradients, no background scenery, no people.
Generous white space. Crisp textbook-diagram clarity. Landscape 4:3 composition.

SUBJECT: A two-panel diagram showing the institutional knowledge base of a
cognitive edge device.

TITLE: a single centred title bar across the top reading "SKCET KNOWLEDGE BASE".

CENTRE: below the title, draw the compact stationary cognitive device, small, as a
rounded upright enclosure with a display face showing two glowing warm-orange oval
eyes and a thin smile arc, standing on a weighted trapezoidal base. It has NO arms
and NO legs. Two thin warm-orange arrows fan out from it, one to the left panel and
one to the right panel.

LEFT PANEL, headed "MAPS INTELLIGENCE":
A simplified flat top-down campus map drawn with light grey blocks and thin
outlines, with a warm-orange dashed route line and a location pin. Around the map,
four small line icons each with a short UPPERCASE caption:
"CLASSROOMS" "LABORATORIES" "DEPARTMENT OFFICES" "CAFETERIA"
Beneath the panel, a small speech bubble containing the words
"WHERE IS THE AI AND ML DEPARTMENT"

RIGHT PANEL, headed "CURRICULUM INTELLIGENCE":
An open book with a graduation cap above it, beside a stack of document cards.
Around them, four small line icons each with a short UPPERCASE caption:
"SYLLABUS" "COURSE OUTCOMES" "ACADEMIC REGULATIONS" "SUBJECT DETAILS"
Beneath the panel, a small speech bubble containing the words
"WHAT IS IN SEMESTER FIVE"

BOTTOM: centred, a small row of five language script glyph chips in light grey with
a thin warm-orange border, captioned "MULTILINGUAL, SEVENTY LANGUAGES".

NEGATIVE: robotic arms, hands, fingers, legs, humanoid robot, android body, servo
motors, walking robot, photographic campus imagery, gradients, photorealistic
render, 3D render, drop shadows, background scenery, people, watermark, signature,
blurry text, misspelled labels.
```

---

## FIGURE 8 — Display face expression sheet

*NEW, optional but strong. Proves the face is software, which is the whole argument of the proposal. Aspect ratio 16:9 (2752 × 1536).*

```
STYLE: Clean flat vector illustration for an academic research proposal. Thin
uniform dark-charcoal outlines. Very light warm grey background (#F7F7F5). Display
bezels in dark charcoal, screens in near-black. Exactly one accent colour, warm
orange (#F2A263), used only for the eyes and mouth arcs. Captions in UPPERCASE dark
grey sans-serif, Helvetica or Inter style. No photorealism, no drop shadows, no
gradients, no background scenery, no people. Generous white space. Crisp
textbook-diagram clarity. Landscape 16:9 composition.

SUBJECT: An expression sheet. Six identical rounded-rectangle display panels
arranged in a grid, three across and two down, evenly spaced and perfectly aligned.
Each panel is a 7-inch LCD in a thin dark bezel with a very dark screen. On each
screen, an animated face is drawn using ONLY two warm-orange glowing shapes for the
eyes and one thin warm-orange arc or line for the mouth. Minimal, geometric,
friendly. No nose, no eyebrows, no cheeks, no other facial features of any kind.

THE SIX STATES, each with a small UPPERCASE caption centred beneath its panel:
1. Two calm oval eyes and a gentle upward smile arc — "IDLE"
2. Two wide round eyes and a small open oval mouth — "LISTENING"
3. Two oval eyes with a thin horizontal equaliser bar as the mouth — "SPEAKING"
4. Two eyes, one slightly narrowed, and a short flat mouth line — "THINKING"
5. Two crescent closed happy eyes and a wide smile arc — "GREETING"
6. Two eyes looking to one side, with a small warm-orange arrow glyph beside the
   mouth arc — "GUIDING"

All six panels must be identical in size, bezel style and alignment.

NEGATIVE: human face, realistic eyes, eyeballs, pupils with detail, eyebrows, nose,
teeth, lips, skin, robot head, robot body, arms, hands, legs, humanoid, gradients,
photorealistic render, 3D render, drop shadows, background scenery, people,
watermark, signature, blurry text, misspelled labels, uneven grid, extra panels.
```

---

## Generation notes

- **Generate Figure 1 first.** Once you have a device silhouette you like, attach that image as a reference to Figures 3, 5, 6 and 7 and add this line to the prompt: *"Keep the device shape, proportions and display face exactly consistent with the attached reference image."* This is what makes the six figures look like one product instead of six unrelated pictures.
- **Aspect ratios** match the existing document images, so the Word layout will not shift:
  - 4:3 landscape → Figures 1, 5, 7
  - 3:4 portrait → Figures 2, 4
  - 16:9 landscape → Figures 3, 6, 8
- **If arms still appear**, add: *"The device is a stationary appliance similar to a smart display or a kiosk terminal. It is not a robot with a body."* Framing it as an appliance works better than negating limbs.
- **If label text comes out garbled**, generate the illustration without labels, then add the callout text in PowerPoint or Word. Nano Banana handles short uppercase strings well but gets unreliable past four or five words.

---

## Document text that contradicts the new figures

New images alone will not fix the proposal — this text still describes a half-humanoid and must be edited to match.

| Location | Current text | Change to |
|---|---|---|
| §2 Research Idea | "expressive head, a torso that carries the computer, and a pair of gesture arms" | "an expressive display face, a compact enclosure that carries the edge computer, and a sensor head" |
| §2 | "turns its head and gestures towards the speaker" | "turns its gaze on the display face towards the speaker and shows the answer on screen" |
| §5 Objective 3 | "integrate 24 servo joints across head, neck and gesture arms" | Rewrite around display-face expression rendering, on-screen gaze tracking, and beam-formed speaker direction |
| §5 Objective 3 | "measure speaker tracking accuracy and gesture repeatability" | "measure speaker direction accuracy and display face response latency" |
| §7 Budget lines 5, 6, 7 | Head/neck servo set ₹14,600; gesture arm servo set ₹17,500; PCA9685 ₹700 = **₹32,800** | Remove. Reallocate to display, mic array, NVMe, knowledge-base development and testing. Total must stay ₹2,00,000. |
| §7 line 8 | "Motion controller and 7 inch display" | "Display driver board and 7 inch capacitive touch display" |
| §7 line 11 | Fabrication of "head, torso and arm bodies" | "enclosure, sensor housing and base" |
| §1 Summary | "two arms that gesture, point and shake hands" | Delete. Replace with the display face and on-screen map/syllabus output |
| §3 Design Approach | "Each arm has six degrees of freedom, enough for a proper handshake" | Delete the whole arm paragraph |
| §4 Hardware | "Gesture arms cover the two six degree of freedom assemblies" | "Memory and knowledge store covers the NVMe drive and the institutional corpus" |
| §8 Tech stack, Motion row | "24 servo motors" | Replace row with "Display and interaction: 7 inch touch display, animated face renderer, audio beam forming" |
| §9 Fund allocation | "Head and arm motion ₹40,300" | Replace block with "Display and interaction" plus an increased "Knowledge base and testing" block |

Everything else — the edge-only argument, the SKCET knowledge base, face-linked memory, multilingual coverage, the ₹2,00,000 total, the SDG mapping — holds as written, and is stronger without the arms, because the whole case is that the *intelligence* is the contribution.
