// What the score shows in place of the full score: the lead sheet (the tune, the chord names and a left-hand
// pattern), the solo loop (the pattern with the right hand free), or the scale of the song's key.
// The choosing is here; the notes are worked out in arranger/lead.py and arranger/solo.py. What is chosen is
// remembered for each song on this computer.
//
// Loaded after app.js and practice.js and uses their helpers ($, el, state, run, hooks, player).
"use strict";

const leadView = { choices: null };

function leadKept() {
  try { return JSON.parse(localStorage.getItem("arranger.lead") || "{}"); } catch (e) { return {}; }
}

function leadRemember() {
  if (!state.filename) return;
  try {
    const all = leadKept();
    all[state.filename] = { view: $("view").value, melody: $("lead-melody").value, hook: $("lead-hook").value, pattern: $("lead-pattern").value,
                            written: $("lead-written").checked, step: $("solo-step").value,
                            right: $("sing-right").value, key: $("sing-key").value, mine: $("sing-mine").checked, mineBars: $("sing-mine-bars").value, hold: $("sing-hold").checked, guide: $("sing-guide").checked, songbook: $("sing-songbook").checked };
    localStorage.setItem("arranger.lead", JSON.stringify(all));
  } catch (e) { /* no storage here */ }
}

function fillSelect(id, options, value) {
  const select = $(id);
  select.replaceChildren(...options.map(([v, words]) => el("option", { value: String(v), text: words })));
  if (options.some(([v]) => String(v) === String(value))) select.value = String(value);
}

// Only the choices that belong to what is showing.
function leadShowChoices() {
  const view = $("view").value;
  $("lead-opts").hidden = view === "full" || view === "scale";
  const step = $("solo-step").value;
  for (const label of document.querySelectorAll("#lead-opts label")) {
    label.hidden = !label.classList.contains("for-" + view) || (!!label.dataset.steps && !label.dataset.steps.split(",").includes(step));
  }
}

// A song was opened: offer its lines for the tune and the hook, with a first guess, or what was chosen last time.
hooks.info = () => {
  let c = null;
  try { c = JSON.parse(state.web.lead_choices()); } catch (e) { /* no lead sheet for this one */ }
  leadView.choices = c;
  $("view").disabled = !c;
  if (!c) { $("view").value = "full"; leadShowChoices(); return; }
  const kept = leadKept()[state.filename] || {};
  const lines = c.lines.map((n) => [n, n]);
  fillSelect("lead-melody", lines, kept.melody || c.melody);
  fillSelect("lead-hook", [["", "nothing"], ...lines], "hook" in kept ? kept.hook : c.hook);
  fillSelect("lead-pattern", c.patterns, kept.pattern || "roots");
  fillSelect("solo-step", c.steps.map(([n, words]) => [n, `${n}. ${words}`]), kept.step || 1);
  fillSelect("sing-right", c.right_patterns || [["held", "a chord held at each chord name"]], kept.right || "held");
  $("sing-key").value = kept.key || "0";
  $("sing-guide").checked = !!kept.guide;
  $("sing-songbook").checked = !!kept.songbook;
  $("sing-mine").checked = "mine" in kept ? !!kept.mine : true;
  $("sing-mine-bars").value = kept.mineBars || "";
  $("sing-hold").checked = "hold" in kept ? !!kept.hold : true;
  $("lead-written").checked = "written" in kept ? !!kept.written : true;
  // The lead sheet is gone: a song last shown as one opens as the Accompaniment (the tune and a left-hand pattern).
  $("view").value = kept.view === "lead" ? "sing" : ["sing", "solo", "scale"].includes(kept.view) ? kept.view : "full";
  leadShowChoices();
};

// What the score should show, or nothing when the full score is wanted.
hooks.lead = () => {
  const c = leadView.choices;
  const view = $("view").value;
  if (!c || view === "full") return null;
  if (view === "scale") return { kind: "scale", subtitle: "" };
  const pattern = $("lead-pattern").value || "roots";
  const words = (c.patterns.find(([k]) => k === pattern) || [, pattern])[1];
  if (view === "solo") {
    const step = Number($("solo-step").value) || 1;
    // Step 5 writes the tune; step 6 places its calls from the first bar of the loop, so the loop opens with one.
    return { kind: "solo", pattern, bass: c.bass, step, melody: $("lead-melody").value, start: Number($("from-bar").value) || 1,
             distance: Number($("solo-distance").value) || 1,
             subtitle: "Solo loop. Left hand: " + words + (step === 5 ? ". Right hand: the tune, to decorate" : CALL_STEPS.includes(step) ? ". Right hand: the page's calls" : "") };
  }
  if (!$("lead-melody").value) return null;
  if (view === "sing") {
    const right = $("sing-right").value || "held";
    const rwords = ((c.right_patterns || []).find(([k]) => k === right) || [, right])[1];
    const key = Number($("sing-key").value) || 0;
    return { kind: "sing", melody: $("lead-melody").value, right, pattern, bass: c.bass, key, songbook: $("sing-songbook").checked,
             mine: $("sing-mine").checked, mine_bars: $("sing-mine-bars").value, hold: $("sing-hold").checked,
             subtitle: "Accompaniment. " + ($("sing-songbook").checked ? "Chord names and words only" : "Right hand: " + rwords + ". Left hand: " + words)
                       + (key ? `. Key: ${key > 0 ? "up" : "down"} ${Math.abs(key)}` : "") };
  }
  return {
    kind: "lead", melody: $("lead-melody").value, hook: $("lead-hook").value, pattern, bass: c.bass, written: $("lead-written").checked,
    subtitle: "Lead sheet. Left hand: " + words,
  };
};

// Show something else, as if it had been chosen by hand. Resolves when the score has been drawn.
async function setView(view, choices) {
  if ($("view").disabled) return false;
  $("view").value = view;
  for (const [id, value] of Object.entries(choices || {})) if ([...$(id).options].some((o) => o.value === String(value))) $(id).value = String(value);
  leadShowChoices();
  leadRemember();
  if (hooks.viewChanged) hooks.viewChanged();
  await run();
  return true;
}

hooks.leadSaid = (text) => { $("lead-say").textContent = text || ""; };

// The steps at which the page plays calls and Tim answers.
const CALL_STEPS = [6, 8, 9, 10, 11];

$("sing-guide").addEventListener("change", leadRemember);     // the guide is played, not drawn: nothing to work out again
for (const id of ["view", "lead-melody", "lead-hook", "lead-pattern", "lead-written", "solo-step", "solo-distance", "sing-right", "sing-key", "sing-songbook", "sing-mine", "sing-mine-bars", "sing-hold"]) {
  $(id).addEventListener("change", () => {
    leadShowChoices();
    leadRemember();
    if (id === "solo-step" || id === "view") soloHear();
    if (id === "view" && hooks.viewChanged) hooks.viewChanged();
    run();
  });
}

// What the page plays suits the step: at step 6 it must play the calls (both hands); at step 5 not the tune,
// which is yours to decorate (the left hand only).
function soloHear() {
  if ($("view").value !== "solo") return;
  const step = Number($("solo-step").value);
  const want = CALL_STEPS.includes(step) ? "both" : step === 5 && ($("hear").value === "both" || $("hear").value === "right") ? "left" : null;
  if (!want || $("hear").value === want) return;
  $("hear").value = want;
  $("hear").dispatchEvent(new Event("change"));
}

// Step 6's calls start at the loop's first bar: a new first bar moves them.
$("from-bar").addEventListener("change", () => {
  if ($("view").value === "solo" && CALL_STEPS.includes(Number($("solo-step").value))) run();
});

// ---------------------------------------------------------------- the keyboard under the solo loop

const KEYS = { low: 48, high: 84 };      // the C below middle C up to the C two octaves above it
const BLACK = [1, 3, 6, 8, 10];

function drawKeys() {
  const solo = state.result && state.result.solo;
  $("solo-strip").hidden = !solo;
  if (!solo) return;
  const box = $("keys");
  box.replaceChildren();
  const whites = [];
  for (let p = KEYS.low; p <= KEYS.high; p++) if (!BLACK.includes(p % 12)) whites.push(p);
  const width = 100 / whites.length;
  // Step 7: the keyboard shows one chord's scale at a time, starting with the first chord of the loop.
  const first = solo.by_chord ? chordAtQ(solo, loopStart()) : null;
  const pcs = first ? first[3] : solo.pcs;
  const key = (p, black, left) => {
    const safe = pcs.includes(p % 12);
    const k = el("div", { class: "key" + (black ? " black" : "") + (safe ? " safe" : "") + (p % 12 === solo.home ? " home" : ""), "data-pitch": p },
      safe ? el("span", { text: solo.names[p % 12] }) : "");
    k.style.left = left + "%";
    k.style.width = (black ? width * 0.62 : width) + "%";
    return k;
  };
  whites.forEach((p, i) => box.append(key(p, false, i * width)));
  whites.forEach((p, i) => { if (BLACK.includes((p + 1) % 12) && p + 1 <= KEYS.high) box.append(key(p + 1, true, (i + 1) * width - width * 0.31)); });
  $("solo-say").textContent = [solo.says, solo.guitar, solo.calls ? "" : "Let the page play the left hand (The page plays: the left hand only) until yours runs by itself."].filter(Boolean).join(" ");
  $("solo-turn").textContent = "";
  ringed = undefined;
  ringChord(first);
}

// The chord sounding at a time (in quarter notes), or null before the first.
function chordAtQ(solo, q) {
  let found = null;
  for (const c of solo.chords) { if (c[0] <= q + 0.02) found = c; else break; }
  return found;
}
function loopStart() {
  const out = state.result;
  const b = Math.min(Math.max(1, Number($("from-bar").value) || 1), out.bars.length);
  return out.bars[b - 1][0];
}

// Steps 7 and 8: label the keys of this chord's scale; the rest stay plain. Step 8 also labels the chord's bebop
// passing note, in a second colour.
// Step 9 colours the chord's two triads, one colour each.
// Steps 10 and 11 label the outside notes in orange.
function labelScale(solo, pcs, bebop, pair, slip) {
  for (const k of $("keys").children) {
    const pc = Number(k.dataset.pitch) % 12, safe = pcs.includes(pc);
    const pass = (bebop != null && pc === bebop && !safe) || (!!slip && slip.includes(pc));
    k.classList.toggle("safe", safe);
    k.classList.toggle("bebop", bebop != null && pc === bebop && !safe);
    k.classList.toggle("slip", !!slip && slip.includes(pc));
    k.classList.toggle("pair-a", !!pair && pair[0][2].includes(pc));
    k.classList.toggle("pair-b", !!pair && pair[1][2].includes(pc));
    k.classList.toggle("home", pc === solo.home && safe);
    const had = k.querySelector("span");
    if ((safe || pass) && !had) k.append(el("span", { text: solo.names[pc] }));
    if (!(safe || pass) && had) had.remove();
  }
}

// Ring the notes of the chord that is sounding (step 4 asks for them on the strong beats; at the other steps they are a quiet hint).
let ringed = null;
function ringChord(chord) {
  if (chord === ringed) return;
  ringed = chord;
  const solo = state.result && state.result.solo;
  if (solo && solo.by_chord && chord && chord[3]) labelScale(solo, chord[3], chord[4], chord[5], chord[6]);
  const pair = chord && chord[5];
  let words = !chord ? "" : pair ? `${chord[1]}: ${pair.map((t) => solo.names[t[0]] + t[1]).join(" + ")}` : chord[1];
  // Steps 10 and 11: how long he may stay outside over this chord.
  if (chord && solo && solo.outside) words += ` · back within ${Listen.outsideAllowed(state.result, solo, chord[0], $("solo-outside-time").value).words}`;
  $("solo-chord").textContent = words;
  for (const k of $("keys").children) k.classList.toggle("ring", !!chord && chord[2].includes(Number(k.dataset.pitch) % 12));
}

hooks.tick = (quarter) => {
  const solo = state.result && state.result.solo;
  if (!solo) return;
  let found = null;
  for (const c of solo.chords) { if (c[0] <= quarter + 0.02) found = c; else break; }
  ringChord(found);
  // Step 5: the tune's note now, outlined. Step 6: whose turn it is.
  if (solo.tune_all) {
    const n = solo.tune_all.find(([s, e]) => s <= quarter + 0.02 && quarter < e);
    const pitch = n ? n[2] : null;
    for (const k of $("keys").children) k.classList.toggle("tune", Number(k.dataset.pitch) === pitch);
  }
  if (solo.calls) {
    const c = solo.calls.find(([s, , e]) => s <= quarter + 0.02 && quarter < e);
    $("solo-turn").textContent = !c ? "" : quarter < c[1] - 0.02 ? "The page's call" : "Your answer";
    $("solo-turn").className = c && quarter >= c[1] - 0.02 ? "yours" : "";
  }
};

// A key Tim struck lights up: green on a safe note, red outside them. Left-hand notes are left alone.
hooks.struck = (pitch) => {
  const solo = state.result && state.result.solo;
  if (!solo || pitch < solo.split) return;
  const k = $("keys").querySelector(`[data-pitch="${pitch}"]`);
  if (!k) return;
  const now = solo.by_chord && ringed ? ringed[3] : solo.pcs;
  // From step 8 a note outside the scale is not wrong: it may be a passing note. It lights up plain grey.
  const cls = now.includes(pitch % 12) || (ringed && ringed[4] === pitch % 12) ? "hit"
    : ringed && ringed[6] && ringed[6].includes(pitch % 12) ? "slip-hit" : solo.passing_ok || solo.no_marks ? "pass" : "miss";
  k.classList.add(cls);
  setTimeout(() => k.classList.remove(cls), 260);
};

hooks.drawn = drawKeys;

// A new "how long outside" shows at once beside the chord.
$("solo-outside-time").addEventListener("change", () => { const r = ringed; ringed = undefined; ringChord(r); });
