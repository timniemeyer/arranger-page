// The page listens. A MIDI keyboard comes in here; what was played is marked on the score by listen.js;
// trouble spots become drills; clean plays are counted towards "mastered"; and all of it is kept with the
// song (on the shelf where there is one, in this browser otherwise).
//
// Loaded after app.js and uses its helpers ($, el, state, player, strike, play, stopPlayback, barBoxes…).
"use strict";

const coach = {
  access: null,                 // the browser's MIDI access, once given
  names: [],                    // the keyboards it can see
  played: [],                   // notes struck while the music plays: { t (seconds on the sound clock), pitch }
  wait: null,                   // "Wait for me" in progress: { w, from, to, hands }
  marks: null,                  // the last pass: { result, how }
  key: null, doc: null,         // whose progress is open, and the progress itself
  loading: 0,
  settings: { days: 3, oneIn: 10 },
  settingsFromShelf: false,
  drill: null,                  // the trouble spot being drilled
  before: null,                 // the bars, speed and loop as they were before a drill began
};

const today = () => new Date().toLocaleDateString("en-CA");                       // 2026-12-10, in local time
const dayText = (d) => new Date(d + "T12:00:00").toLocaleDateString([], { month: "short", day: "numeric" });
const emptyProgress = () => ({ label: "", cleanDays: [], spots: [], passes: [] });

function listenSay(text) { $("listen-say").textContent = text || ""; }

// ---------------------------------------------------------------- the keyboard

function showKeyboard(text, bad) {
  const say = $("kb-say");
  say.textContent = text;
  say.className = bad ? "bad" : "";
}

function wireKeyboards() {
  coach.names = [];
  for (const input of coach.access.inputs.values()) {
    if (input.state === "disconnected") continue;
    input.onmidimessage = onMidi;
    coach.names.push(input.name || "MIDI keyboard");
  }
  $("kb-connect").hidden = true;
  showKeyboard(coach.names.length ? "Hearing: " + coach.names.join(", ") : "No keyboard found yet. Plug it in: it is noticed by itself.", !coach.names.length);
}

async function connectKeyboard(asked) {
  if (asked) wakeSound();
  if (!navigator.requestMIDIAccess) {
    showKeyboard("This browser cannot hear a MIDI keyboard. Use Chrome on the laptop.", true);
    return false;
  }
  try {
    coach.access = await navigator.requestMIDIAccess();
  } catch (e) {
    // Said plainly, because it decides where the page can be used from.
    if (asked) {
      showKeyboard("The page was not allowed to hear a keyboard here (" + ((e && e.name) || "refused") + ").", true);
      // A copy shown inside a frame is refused; the practice page at a plain web address is not.
      const where = (window.ARRANGER_CONFIG || {}).practicePage;
      if (where && !location.href.startsWith(where)) {
        const link = document.createElement("a");
        link.href = where; link.target = "_blank"; link.rel = "noopener"; link.textContent = where;
        $("kb-say").append(" To practise with the keyboard, open this address in Chrome: ", link, ".");
        // The Mac app (installed from the Claude desktop app) is refused too: tried Dec 12, 2026. So it is not offered.
      } else if (where) {
        $("kb-say").append(" If Chrome asked and Block was pressed: click the icon at the left of the address, allow MIDI devices, and load the page again.");
      }
    }
    return false;
  }
  coach.access.onstatechange = wireKeyboards;
  wireKeyboards();
  try { localStorage.setItem("arranger.keyboard", "1"); } catch (e) { /* no storage here */ }
  return true;
}

function onMidi(e) {
  const [status, pitch, loud] = e.data;
  if (hooks.midiFirst && hooks.midiFirst(status, pitch, loud)) return;      // the key or pedal that starts Talk
  if ((status & 0xf0) === 0x90 && loud > 0) struck(pitch, loud, e.timeStamp || performance.now());
  else if ((status & 0xf0) === 0x80 || ((status & 0xf0) === 0x90 && loud === 0)) released(pitch, e.timeStamp || performance.now());
}

// A key came up: only Play a line in needs to know (for how long each note was held).
function released(pitch, ms, at) {
  if (typeof PlayIn !== "undefined" && PlayIn.recording && player.ctx) PlayIn.up(pitch, at ?? heardAt(ms));
}

// The sound engine can only be started from a click, so every button here wakes it.
function wakeSound() {
  try {
    player.ctx = player.ctx || new (window.AudioContext || window.webkitAudioContext)();
    player.ctx.resume();
  } catch (e) { /* no sound: listening still works */ }
}

// When a key was struck, on the sound engine's clock as it is heard through the loudspeakers.
function heardAt(ms) {
  const ctx = player.ctx;
  try {
    const stamp = ctx.getOutputTimestamp();
    if (stamp && stamp.performanceTime > 0) return stamp.contextTime + (ms - stamp.performanceTime) / 1000;
  } catch (e) { /* the plainer way, then */ }
  return ctx.currentTime - (performance.now() - ms) / 1000 - (ctx.outputLatency || ctx.baseLatency || 0);
}

// A key went down. `at` (seconds on the sound clock) is given only by the checks, which have no real keyboard.
function struck(pitch, loud, ms, at) {
  if ($("sound-me").checked && player.ctx && player.ctx.state === "running") {
    try { strike(pitch, player.ctx.currentTime, 0.6, 0.06 + 0.2 * (loud / 127)); } catch (e) { /* silent, then */ }
  }
  if (hooks.struck) hooks.struck(pitch);
  if (typeof PlayIn !== "undefined" && PlayIn.recording) { if (player.run && player.ctx) PlayIn.down(pitch, at ?? heardAt(ms)); return; }
  if (coach.wait) { waitPress(pitch); return; }
  if (player.run && player.ctx) coach.played.push({ t: at ?? heardAt(ms), pitch, loud });
}

// ---------------------------------------------------------------- playing along with the click

const barEnd = (out, b) => out.bars[b - 1][0] + out.bars[b - 1][1];
const wholeSong = (out, from, to) => from === 1 && to === out.bars.length;

hooks.beforePlay = () => { if (coach.wait) stopWait(false); coach.played = []; };

// One time round has ended (or the piece has): mark what was played in it.
hooks.roundEnded = (run, at, final) => {
  if (final) run.finished = true;
  if (run.recording) { coach.played = []; if (final) PlayIn.done(run); return; }   // Play a line in: kept, not marked
  if (run.listen) { coach.played = []; return; }    // Listen: nothing played along is marked or counted
  const out = state.result;
  const endT = at + (barEnd(out, run.to) - run.startQ) * run.spq;
  // Notes struck just before the bar line belong to the next time round's first beat.
  const cut = final ? Infinity : endT - 0.08;
  const mine = coach.played.filter((p) => p.t < cut);
  coach.played = coach.played.filter((p) => p.t >= cut);
  if (!mine.length) return;   // nothing was played: only listening
  const hands = $("listen-hand").value;
  const played = mine.map((p) => ({ q: run.startQ + (p.t - at) / run.spq, pitch: p.pitch, loud: p.loud }));
  if (out.solo) { soloRound(out, run, played); return; }
  const result = Listen.score(out, { from: run.from, to: run.to, hands, spq: run.spq }, played);
  if (out.scale) { scaleRound(out, run, result, hands); return; }
  passDone(result, { kind: "along", from: run.from, to: run.to, speed: run.speed, hands, wholeSong: wholeSong(out, run.from, run.to), stopped: false });
};

// A time round the solo loop. The left hand is marked as written, unless the page is playing it; the right hand is
// free, and is counted: how many notes, how many outside the safe ones, and (step 4) chord notes on the strong beats.
function soloRound(out, run, played) {
  const solo = out.solo;
  const pagePlaysLeft = run.hear === "left" || run.hear === "both";
  const hands = pagePlaysLeft ? "none" : "left";
  const opts = { from: run.from, to: run.to, hands, spq: run.spq, freeFrom: pagePlaysLeft ? 0 : solo.split };
  const result = Listen.score(out, opts, played);
  const stats = Listen.soloStats(out, pagePlaysLeft ? { ...solo, split: 0 } : solo, opts, played);
  for (const b of solo.passing_ok || solo.no_marks ? [] : Object.keys(stats.outsideBars).map(Number)) {   // from step 8 nothing is "outside"
    result.bars[b].marks.push("outside");
    if (!result.marked.includes(b)) result.marked.push(b);
  }
  result.marked.sort((a, b) => a - b);
  const said = [];
  if (hands === "left") {
    const slips = Object.values(result.bars).filter((b) => b.marks.some((m) => m !== "outside")).length;
    said.push(slips ? `Left hand: ${result.total - slips} of ${result.total} bars held the pattern.` : "Left hand: the pattern held all the way.");
  }
  if (!stats.total) said.push(`Nothing in the right hand yet. Try a rhythm on ${solo.names[solo.home]}.`);
  else {
    const of = out.lead.step === 7 ? "outside the chord's scale" : out.lead.step === 9 ? "outside the triad pair" : "outside the safe notes";
    if (solo.outside) {
      const o = Listen.outsideStats(out, pagePlaysLeft ? { ...solo, split: 0 } : solo, opts, played, $("solo-outside-time").value);
      said.push(`Right hand: ${stats.total} note${stats.total === 1 ? "" : "s"}. ` + (o.trips
        ? `Went outside ${o.trips} time${o.trips === 1 ? "" : "s"}, came back in time on ${o.back}` + (o.late.length ? ` (late in bar${o.late.length === 1 ? "" : "s"} ${[...new Set(o.late)].join(", ")}).` : ".")
        : "No trip outside yet: play a phrase on the orange keys, then come home."));
    } else if (solo.passing_ok) said.push(`Right hand: ${stats.total} note${stats.total === 1 ? "" : "s"}` + (stats.passing ? `, ${stats.passing} passing note${stats.passing === 1 ? "" : "s"}: ${stats.resolved} moved on to a chord note.` : ", all of them in the chord's scale."));
    else said.push(`Right hand: ${stats.total} note${stats.total === 1 ? "" : "s"}, ` + (stats.outside ? `${stats.outside} ${of}.` : "all of them safe."));
    if ([4, 6, 7, 8, 9, 10, 11].includes(out.lead.step) && stats.strong) said.push(`A chord note on ${stats.landed} of ${stats.strong} strong beats.`);
  }
  const judged = pagePlaysLeft ? { ...solo, split: 0 } : solo;
  if (out.lead.step === 5) {
    const t = Listen.tuneStats(out, judged, opts, played);
    if (t.main && stats.total) {
      said.push(`The tune came through on ${t.kept} of its ${t.main} notes on the beat` + (t.decorations ? `, with ${t.decorations} notes of your own around them.` : "."));
      if (t.kept < t.main / 2) said.push("Lean on the tune more: its notes on the beat are what keep it recognizable.");
      else if (!t.decorations) said.push("That was the tune as written: now dress it up.");
    }
  }
  if ([6, 8, 9, 10, 11].includes(out.lead.step)) {
    const t = Listen.tradeStats(out, judged, opts, played);
    if (t.calls) {
      said.push(`You answered ${t.answered} of ${t.calls} call${t.calls === 1 ? "" : "s"}.`);
      if (t.over) said.push(`${t.over} note${t.over === 1 ? "" : "s"} fell in the page's bars: leave the call to it, then answer.`);
    } else said.push("No call fits inside these bars: choose four bars or more, starting where a call starts.");
  }
  passDone(result, { kind: "solo", from: run.from, to: run.to, speed: run.speed, hands, wholeSong: false, stopped: false, step: out.lead.step }, said.join(" "));
}

// A time through the scale: the usual marks, and how even it was, with the thumb's crossings looked at closely.
function scaleRound(out, run, result, hands) {
  const said = [Listen.say(result, { from: run.from, to: run.to, speed: run.speed, out })];
  for (const hand of hands === "both" ? ["right", "left"] : [hands]) {
    const even = Listen.evenness(result.hits, hand);
    if (!even) continue;
    const crossing = out.scale.crossings.some(([q, h]) => h === hand && Math.abs(q - even.worst.q) < 0.01);
    let line = `${hand === "right" ? "Right" : "Left"} hand: most notes within ${even.spread} ms of even.`;
    if (Math.abs(even.worst.ms) >= 40) line += ` The biggest hitch was ${Math.abs(even.worst.ms)} ms ${even.worst.ms > 0 ? "late" : "early"}` + (crossing ? ", where the thumb crosses." : ".");
    if (even.loud) line += even.uneven ? ` Loudness uneven (softest ${even.soft}, loudest ${even.loud} of 127).` : " Loudness steady.";
    said.push(line);
  }
  passDone(result, { kind: "scale", from: run.from, to: run.to, speed: run.speed, hands, wholeSong: false, stopped: false }, said.join(" "));
}

// Stopped part-way: mark the bars that were played right through, if any were.
hooks.stopped = (run) => {
  const mine = coach.played;
  coach.played = [];
  if (run.recording) { PlayIn.done(run); return; }
  if (run.listen) return;
  if (run.finished || !mine.length || !player.ctx) return;
  const out = state.result;
  if (out.solo || out.scale) return;      // these are judged a whole time round at once
  const q = run.startQ + (player.ctx.currentTime - run.at) / run.spq;
  let to = run.from - 1;
  while (to < run.to && barEnd(out, to + 1) <= q) to++;
  if (to < run.from) return;
  const hands = $("listen-hand").value;
  const played = mine.map((p) => ({ q: run.startQ + (p.t - run.at) / run.spq, pitch: p.pitch }));
  const result = Listen.score(out, { from: run.from, to, hands, spq: run.spq }, played);
  passDone(result, { kind: "along", from: run.from, to, speed: run.speed, hands, wholeSong: false, stopped: true });
};

// ---------------------------------------------------------------- what a pass leads to

// `words`, when given, is said in place of the usual sentence (the solo loop and the scale have their own).
function passDone(result, how, words) {
  coach.marks = { result, how };
  drawListenMarks();
  const doc = coach.doc || (coach.doc = emptyProgress());
  const day = today();
  const said = [words || Listen.say(result, { ...how, out: state.result })];
  let restart = null;
  const free = how.kind === "solo" || how.kind === "scale";      // nothing here becomes a trouble spot or a clean play

  const spot = coach.drill && how.kind === "along" && !how.stopped && how.from === coach.drill.from && how.to === coach.drill.to ? coach.drill : null;
  if (free) {
    coach.drill = null;
  } else if (spot) {
    const step = Listen.drillStep(spot, result.marked.length === 0);
    if (step === "clean") said.push("Clean. Once more at this speed.");
    if (step === "again") said.push("Not clean yet: again.");
    if (step === "faster") { said.push(`Clean twice: up to ${spot.speed}%.`); restart = spot.speed; }
    if (step === "slower") { said.push(`Down to ${spot.speed}% for now.`); restart = spot.speed; }
    if (step === "done") { said.push("Clean twice at full speed: this spot is off the list."); coach.drill = null; restart = 0; }
  } else {
    if (coach.drill && (how.from !== coach.drill.from || how.to !== coach.drill.to)) coach.drill = null;
    const before = doc.spots.filter((s) => !s.done).length;
    doc.spots = Listen.mergeSpots(doc.spots, Listen.spotsIn(result), day);
    const now = doc.spots.filter((s) => !s.done).length;
    if (now > before) said.push(`${now - before} new trouble spot${now - before === 1 ? "" : "s"} in the Practice panel.`);
  }

  if (how.kind === "along") {
    // A mastered song played through on a day it was due to come back: the wait before the next time grows.
    if (how.wholeSong && !how.stopped && Listen.due(doc, coach.settings.days, day).due) doc.reviews = (doc.reviews || 0) + 1;
    const verdict = Listen.cleanPlay(result, how, coach.settings);
    if (verdict.clean) {
      if (!doc.cleanDays.includes(day)) doc.cleanDays.push(day);
      const n = doc.cleanDays.length, need = coach.settings.days;
      said.push(n >= need ? "A clean play. This song is mastered." : `A clean play: day ${n} of ${need}.`);
    } else if (how.wholeSong) {
      said.push(`Not counted as a clean play: ${verdict.why}.`);
    }
  }

  doc.passes.push({ at: new Date().toISOString(), day, kind: how.kind, from: how.from, to: how.to, speed: how.speed || 0, hands: how.hands, marked: result.marked, total: result.total, lag: result.lagMs, stopped: !!how.stopped });
  if (doc.passes.length > 40) doc.passes.splice(0, doc.passes.length - 40);
  saveProgress();
  drawPractice();
  listenSay(said.join(" "));

  // A drill that changes speed starts again at the new speed; one that has come clean stops.
  if (restart !== null) {
    setTimeout(() => {
      if (player.run) player.run.finished = true;
      stopPlayback();
      if (restart) { setSpeed(restart); play(); }
      else if (coach.before) {
        // The spot has come clean: put the bars, the speed and the loop back as they were before the drill.
        const b = coach.before;
        coach.before = null;
        $("from-bar").value = b.from; $("to-bar").value = b.to; $("loop").checked = b.loop; $("count-in").checked = b.countIn;
        setSpeed(b.speed);
        markBars();
      }
    }, 0);
  }
}

function setSpeed(percent) {
  $("speed").value = percent;
  $("speed-out").textContent = $("speed").value + "%";
}

// ---------------------------------------------------------------- marks on the score

function drawListenMarks() {
  const sheet = $("sheet");
  for (const old of sheet.querySelectorAll(".listen-marks")) old.remove();
  $("marks-clear").hidden = !coach.marks;
  const svg = sheet.querySelector("svg");
  if (!coach.marks || !state.osmd || !svg) return;
  const { result } = coach.marks;
  const boxes = barBoxes();
  const layer = el("div", { class: "listen-marks" });
  const at = svg.getBoundingClientRect(), base = sheet.getBoundingClientRect();
  layer.style.left = (at.left - base.left) + "px";
  layer.style.top = (at.top - base.top) + "px";
  for (const b of result.marked) {
    if (b > boxes.length) continue;
    const marks = result.bars[b].marks;
    const [x, y, w, h] = boxes[b - 1];
    const kind = marks.includes("wrong") ? "wrong" : marks.includes("apart") ? "apart" : marks.includes("outside") && marks.length === 1 ? "outside" : "time";
    const count = Listen.wrongCount(result.bars[b]);
    const label = (m) => (m === "wrong" && count ? `${count} wrong ${count === 1 ? "note" : "notes"}` : Listen.WORDS[m]);
    const mark = el("div", { class: kind, "data-bar": b }, el("span", { text: marks.map(label).join(" · ") }));
    Object.assign(mark.style, { left: x + "px", top: y + "px", width: w + "px", height: h + "px" });
    layer.append(mark);
  }
  // A ring round each written note that was left out or had another key played in its place.
  for (const sl of result.slips || []) {
    if (sl.written === null) continue;
    const r = noteHeadBox(sl.bar, sl.q - state.result.bars[sl.bar - 1][0], sl.written);
    if (!r) continue;
    const ring = el("i", { class: "slip-note" });
    const pad = 4;
    Object.assign(ring.style, { left: (r.left - at.left - pad) + "px", top: (r.top - at.top - pad) + "px", width: (r.width + 2 * pad) + "px", height: (r.height + 2 * pad) + "px" });
    layer.append(ring);
  }
  sheet.append(layer);
}
hooks.marks = drawListenMarks;

// Where a written note's head is drawn on the screen: the bar, how far into it (in quarter notes), and the key.
// Null when it cannot be found (a swung note, a view that hides that hand): the bar's mark still stands.
function noteHeadBox(bar, offset, pitch) {
  try {
    let staves = state.osmd.GraphicSheet.MeasureList[bar - 1];
    if (state.result && state.result.guide) staves = staves.slice(1);     // Sing and play: the top staff is the tune to sing, not played
    for (const staff of staves) for (const entry of staff.staffEntries) {
      if (Math.abs(entry.relInMeasureTimestamp.RealValue * 4 - offset) > 0.02) continue;
      for (const voice of entry.graphicalVoiceEntries) {
        const notes = voice.notes.filter((gn) => gn.sourceNote && gn.sourceNote.Pitch && !gn.sourceNote.isRest());
        if (!notes.length) continue;
        const group = notes[0].getSVGGElement && notes[0].getSVGGElement();
        if (!group) continue;
        const heads = [...group.querySelectorAll(".vf-notehead")].map((h) => h.getBoundingClientRect()).sort((p, q) => q.top - p.top);
        if (heads.length !== notes.length) continue;
        notes.sort((p, q) => p.sourceNote.Pitch.getHalfTone() - q.sourceNote.Pitch.getHalfTone());
        const i = notes.findIndex((gn) => gn.sourceNote.Pitch.getHalfTone() + 12 === pitch);
        if (i >= 0 && heads[i].width) return heads[i];
      }
    }
  } catch (e) { /* no drawing to look in */ }
  return null;
}

$("marks-clear").addEventListener("click", () => { coach.marks = null; drawListenMarks(); listenSay(""); });

// ---------------------------------------------------------------- wait for me

function cursorTo(q) {
  try {
    const c = state.osmd && state.osmd.cursor;
    if (!c) return;
    c.show();
    if (c.iterator.currentTimeStamp.RealValue * 4 > q + 0.01) c.reset();
    let steps = 0;
    while (!c.iterator.EndReached && c.iterator.currentTimeStamp.RealValue * 4 < q - 0.01 && steps++ < 4000) c.next();
  } catch (e) { /* no cursor: the bar count still shows the place */ }
}

function startWait() {
  const out = state.result;
  if (!out || out.empty) return;
  if (player.timer) stopPlayback();
  wakeSound();
  const { from, to } = practiceRange(out);
  const hands = $("listen-hand").value;
  const moms = Listen.moments(out, from, to, hands);
  if (!moms.length) { listenSay("There is nothing for that hand in those bars."); return; }
  coach.wait = { w: Listen.waiter(moms), from, to, hands };
  $("wait").textContent = "Stop waiting";
  $("wait").classList.add("on");
  try { state.osmd.cursor.reset(); } catch (e) { /* no cursor */ }
  waitShow();
  listenSay(coach.names.length ? `Waiting for you. First: ${Listen.waitingFor(coach.wait.w)}. (C4 is middle C.)` : "Waiting, but no keyboard is connected yet.");
}

function waitShow() {
  const m = coach.wait.w.now;
  cursorTo(m.q);
  $("count").textContent = `bar ${m.bar}  ·  waiting for you`;
}

// With one hand listened to, the page plays the other hand's notes up to the next place it waits.
function soundOtherHand(fromQ, toQ) {
  const { hands } = coach.wait;
  const hear = $("hear").value;
  if (hands === "both" || !player.ctx) return;
  const other = hands === "right" ? "left" : "right";
  if (hear !== "both" && hear !== other) return;
  const spq = 60 / (state.result.tempo * (Number($("speed").value) / 100));
  for (const [start, dur, pitch, staccato, voice] of state.result.notes) {
    if (start < fromQ - 1e-6) continue;
    if (start >= toQ - 1e-6) break;
    if (Listen.handOf(voice) !== other) continue;
    strike(pitch, player.ctx.currentTime + (start - fromQ) * spq, dur * spq * (staccato ? 0.5 : 1), 0.18);
  }
}

function waitPress(pitch) {
  const wt = coach.wait, before = wt.w.now;
  const got = wt.w.press(pitch);
  // Said in words each time, so a wrong note is never only a flicker: what was heard, and what is waited for.
  const heard = Listen.pitchName(pitch) + (pitch === 60 ? " (middle C)" : "");
  if (got === "wrong") {
    $("sheet").classList.add("slip");
    setTimeout(() => $("sheet").classList.remove("slip"), 180);
    // The right key in the wrong octave is said as that: it is the commonest slip when reading above or below the staff.
    const meant = before.notes.filter((n) => wt.w.need.has(n.pitch)).map((n) => ({ n, oct: Listen.octaveWords(pitch, n.pitch) })).find((x) => x.oct);
    listenSay(meant
      ? `Heard ${heard}: the right note, ${meant.oct}. It is written as ${Listen.pitchName(meant.n.pitch)}. (C4 is middle C.)`
      : `Heard ${heard}: not a note of this place. Waiting for: ${Listen.waitingFor(wt.w)}. (C4 is middle C.)`);
    return;
  }
  if (got === "part" || got === "again") {
    listenSay(`Got ${heard}. Still waiting for: ${Listen.waitingFor(wt.w)}.`);
    return;
  }
  if (got !== "moved") return;
  listenSay(wt.w.done ? "" : `Got it. Next: ${Listen.waitingFor(wt.w)}.`);
  const out = state.result;
  soundOtherHand(before.q, wt.w.done ? barEnd(out, wt.to) : wt.w.now.q);
  if (!wt.w.done) { waitShow(); return; }
  // The end of the bars: mark them, then round again or stop.
  passDone(wt.w.result(wt.from, wt.to), { kind: "wait", from: wt.from, to: wt.to, hands: wt.hands, wholeSong: false, stopped: false });
  if ($("loop").checked) {
    coach.wait = { ...wt, w: Listen.waiter(wt.w.moms) };
    try { state.osmd.cursor.reset(); } catch (e) { /* no cursor */ }
    waitShow();
  } else stopWait(true);
}

function stopWait(reachedEnd) {
  const wt = coach.wait;
  if (!wt) return;
  coach.wait = null;
  $("wait").textContent = "Wait for me";
  $("wait").classList.remove("on");
  $("count").textContent = "";
  try { state.osmd.cursor.hide(); } catch (e) { /* no cursor */ }
  // Stopped part-way: mark the bars that were finished.
  if (!reachedEnd && wt.w.now && wt.w.now.bar - 1 >= wt.from && wt.w.i > 0) {
    passDone(wt.w.result(wt.from, wt.w.now.bar - 1), { kind: "wait", from: wt.from, to: wt.w.now.bar - 1, hands: wt.hands, wholeSong: false, stopped: true });
  }
}

$("wait").addEventListener("click", () => { if (coach.wait) stopWait(false); else startWait(); });
$("kb-connect").addEventListener("click", () => connectKeyboard(true));

// ---------------------------------------------------------------- the Practice panel

function spotName(s) { return s.from === s.to ? `Bar ${s.from}` : `Bars ${s.from}–${s.to}`; }

function drawPractice() {
  const doc = coach.doc || emptyProgress();
  const need = coach.settings.days, days = doc.cleanDays;
  const line = $("mastered");
  line.className = days.length >= need ? "yes" : "";
  line.textContent = days.length >= need
    ? `Mastered: clean plays on ${days.map(dayText).join(", ")}.`
    : `Clean plays at full speed: ${days.length} of ${need} days` + (days.length ? ` (${days.map(dayText).join(", ")}).` : ".");
  const list = $("spots");
  list.replaceChildren();
  const open = doc.spots.filter((s) => !s.done);
  for (const s of open) {
    const drilling = coach.drill === s;
    list.append(el("li", { class: drilling ? "open" : "" },
      el("div", { class: "what" },
        el("span", { text: spotName(s) + ": " + s.why.map((m) => Listen.WORDS[m]).join(", ") }),
        el("span", { class: "meta", text: `drill at ${s.speed}%` + (s.streak ? `, clean ${s.streak} time${s.streak === 1 ? "" : "s"} so far` : "") })),
      el("div", { class: "acts" },
        el("button", { class: "btn small", type: "button", text: "Drill", title: "Loop these bars, slowly to start; it speeds up as they come clean.", onclick: () => startDrill(s) }),
        el("button", { class: "btn small quiet", type: "button", text: "Take off", title: "Take this spot off the list.", onclick: () => { s.done = true; s.off = true; if (coach.drill === s) coach.drill = null; saveProgress(); drawPractice(); } }))));
  }
  const done = doc.spots.filter((s) => s.done && !s.off).length;
  $("no-spots").hidden = open.length > 0;
  $("no-spots").textContent = done
    ? `No trouble spots left. ${done} ${done === 1 ? "has" : "have"} come clean.`
    : "No trouble spots yet. Connect your keyboard (top right) and play along: bars that go wrong are listed here to drill.";
  $("practice-kept").textContent = coach.key && coach.key.onShelf
    ? "Kept with this song on the shelf, so it follows you between computers."
    : state.shelf.db ? "Kept in this browser only. Put the song on the shelf and it follows you between computers."
    : "Kept in this browser only. To take it to another computer: Download this song (in the Song menu, under the song's name), then open that zip there from the same menu. Your practice is added to what is there.";
  $("wait").disabled = !state.result || state.result.empty;
  if (hooks.practiceDrawn) hooks.practiceDrawn();
}

// Loop a trouble spot: slowly to start, faster each time it comes clean twice running.
function startDrill(spot) {
  const out = state.result;
  if (!out || out.empty) return;
  if (coach.wait) stopWait(false);
  if (player.run) player.run.finished = true;
  stopPlayback();
  if (!coach.drill || !coach.before) coach.before = { from: $("from-bar").value, to: $("to-bar").value, loop: $("loop").checked, countIn: $("count-in").checked, speed: $("speed").value };
  coach.drill = spot;
  $("from-bar").value = Math.min(spot.from, out.bars.length);
  $("to-bar").value = Math.min(spot.to, out.bars.length);
  $("loop").checked = true;
  $("count-in").checked = true;
  setSpeed(spot.speed);
  markBars();
  drawPractice();
  listenSay(`${spotName(spot)} over and over at ${spot.speed}%. Play along: clean twice and it speeds up.`);
  play();
}

// ---------------------------------------------------------------- keeping it

function progressKey() {
  let version = (state.meta.subtitle || "main").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "main";
  // The lead sheet with a left-hand pattern is practised as its own thing: its spots and clean days are kept apart.
  const lead = hooks.lead ? hooks.lead() : null;
  if (lead) version = (version + "--" + lead.kind + (lead.kind === "lead" ? "-" + lead.pattern.replace(/_/g, "-") : "")).slice(0, 90);
  const onShelf = !!(state.shelf.db && state.shelf.song);
  return { song: onShelf ? state.shelf.song : "here:" + (state.filename || ""), version, onShelf, file: state.filename || "" };
}
const keyText = (k) => (k ? `${k.onShelf ? "shelf" : "here"}|${k.song}|${k.version}` : "");

async function readProgress(k) {
  try {
    if (k.onShelf) return (await state.shelf.db.doc(`${SHELF}/${k.song}/practice/${k.version}`).get()).data() || null;
    return await store.get("practice:" + k.song + "/" + k.version);
  } catch (e) { return null; }
}

function saveProgress() {
  const k = coach.key;
  if (!k || !coach.doc) return;
  const doc = JSON.parse(JSON.stringify(coach.doc));
  doc.label = state.meta.subtitle || "";
  doc.updated = new Date().toISOString();
  if (k.onShelf) shelfWrite(() => state.shelf.db.doc(`${SHELF}/${k.song}/practice/${k.version}`).set(doc));
  else store.set("practice:" + k.song + "/" + k.version, doc);
}

// ---------------------------------------------------------------- practice that travels in the song's zip

// All the practice kept in this browser for the song open (every version and view), and the log of sessions.
hooks.practiceOut = async () => {
  const progress = {};
  const k = coach.key || progressKey();
  if (!k.onShelf) {
    const prefix = "practice:" + k.song + "/";
    for (const key of await store.keys(prefix)) {
      const doc = await store.get(key);
      if (doc) progress[key.slice(prefix.length)] = doc;
    }
  }
  // What is open now, even if it has not reached the store yet.
  if (coach.key && coach.doc) progress[coach.key.version] = Listen.mergeProgress(progress[coach.key.version], JSON.parse(JSON.stringify(coach.doc)));
  return { kind: "arranger-practice", version: 1, made: new Date().toISOString(), song: state.meta.title || state.filename || "",
           progress, sessions: hooks.sessionLog ? hooks.sessionLog() : [] };
};

// A zip's practice, added to what this browser has for the same song. Says in words what came in.
hooks.practiceIn = async (zipped) => {
  if (!zipped || zipped.kind !== "arranger-practice") return "";
  const song = "here:" + (state.filename || "");
  let days = 0, spots = 0;
  for (const [version, doc] of Object.entries(zipped.progress || {})) {
    if (!doc || typeof doc !== "object") continue;
    const key = "practice:" + song + "/" + version;
    const merged = Listen.mergeProgress({ ...emptyProgress(), ...((await store.get(key)) || {}) }, { ...emptyProgress(), ...doc });
    await store.set(key, merged);
    days = Math.max(days, merged.cleanDays.length);
    spots += merged.spots.filter((s) => !s.done).length;
  }
  if (hooks.sessionsIn) hooks.sessionsIn(zipped.sessions || []);
  coach.key = null;                    // read again from the store, with what came in
  await songCheck();
  if (!Object.keys(zipped.progress || {}).length) return "";
  return `Your practice from the zip is added in` + (days ? `: clean plays on ${days} day${days === 1 ? "" : "s"}` : "")
    + (spots ? `${days ? "," : ":"} ${spots} trouble spot${spots === 1 ? "" : "s"} to drill` : "") + ".";
};

// Songs with practice in this browser, for old songs coming back where there is no shelf.
hooks.practiceHere = async () => {
  const found = {};
  for (const key of await store.keys("practice:here:")) {
    const rest = key.slice("practice:here:".length);
    const cut = rest.lastIndexOf("/");
    const file = rest.slice(0, cut), version = rest.slice(cut + 1);
    if (version.includes("--")) continue;      // only the full score's practice counts
    (found[file] = found[file] || []).push(await store.get(key));
  }
  return found;
};

// The song or version open may have changed: fetch its progress. Called often, and does nothing when it has not.
async function songCheck() {
  if (!state.info) return;
  loadSettings();
  const k = progressKey();
  if (keyText(k) === keyText(coach.key)) return;
  const was = coach.key, had = coach.doc;
  coach.key = k;
  coach.drill = null;
  const turn = ++coach.loading;
  const got = await readProgress(k);
  if (turn !== coach.loading) return;   // another song was opened meanwhile
  if (got) coach.doc = { ...emptyProgress(), ...got };
  else if (was && !was.onShelf && k.onShelf && was.file === k.file && was.version === k.version && had) {
    coach.doc = had;                    // the song has just been put on the shelf: its progress goes with it
    saveProgress();
  } else coach.doc = emptyProgress();
  drawPractice();
}
hooks.song = songCheck;

// The recipe was run again: the notes may have changed, so the old marks no longer belong to them.
hooks.ran = () => {
  if (coach.wait) stopWait(false);
  coach.marks = null;
  drawListenMarks();
  songCheck();
  drawPractice();
};

// The two numbers of the mastered rule are Tim's to set. Kept on the shelf where there is one, and in this browser.
async function loadSettings() {
  if (coach.settingsFromShelf || !state.shelf.db) return;
  coach.settingsFromShelf = true;
  try {
    const kept = (await state.shelf.db.doc("coach/settings").get()).data();
    if (kept && kept.days) { coach.settings = { days: kept.days, oneIn: kept.oneIn || 10 }; showSettings(); drawPractice(); }
  } catch (e) { /* the numbers in this browser stand */ }
}

function showSettings() {
  $("m-days").value = coach.settings.days;
  $("m-onein").value = coach.settings.oneIn;
}

function settingsChanged() {
  const days = Math.min(14, Math.max(1, Math.round(Number($("m-days").value) || 3)));
  const oneIn = Math.min(50, Math.max(2, Math.round(Number($("m-onein").value) || 10)));
  coach.settings = { days, oneIn };
  showSettings();
  try { localStorage.setItem("arranger.mastered", JSON.stringify(coach.settings)); } catch (e) { /* no storage here */ }
  if (state.shelf.db) shelfWrite(() => state.shelf.db.doc("coach/settings").set({ ...coach.settings, updated: new Date().toISOString() }));
  drawPractice();
}
$("m-days").addEventListener("change", settingsChanged);
$("m-onein").addEventListener("change", settingsChanged);

// ---------------------------------------------------------------- remembered on this computer

try {
  const kept = JSON.parse(localStorage.getItem("arranger.mastered") || "null");
  if (kept && kept.days) coach.settings = { days: kept.days, oneIn: kept.oneIn || 10 };
  const listen = JSON.parse(localStorage.getItem("arranger.listen") || "{}");
  if (listen.hand) $("listen-hand").value = listen.hand;
  if ("sound" in listen) $("sound-me").checked = !!listen.sound;
} catch (e) { /* no storage here */ }
showSettings();

function rememberListen() {
  try { localStorage.setItem("arranger.listen", JSON.stringify({ hand: $("listen-hand").value, sound: $("sound-me").checked })); } catch (e) { /* no storage here */ }
}
$("listen-hand").addEventListener("change", () => { rememberListen(); if (coach.wait) { stopWait(false); startWait(); } });
$("sound-me").addEventListener("change", rememberListen);
// Choosing which hand the page plays sets the other as the one listened to; it can still be changed.
$("hear").addEventListener("change", () => {
  const hear = $("hear").value;
  $("listen-hand").value = hear === "right" ? "left" : hear === "left" ? "right" : "both";
  rememberListen();
});

// A keyboard allowed before is heard again without asking.
try { if (localStorage.getItem("arranger.keyboard") === "1") connectKeyboard(false); } catch (e) { /* no storage here */ }
drawPractice();
