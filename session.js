// A practice session sized to the time there is ("I have 15 minutes"), in four parts: Hands (the scale of
// tonight's song), Comp (one left-hand pattern on a loop), Tune (trouble spots, a new bit, a play-through) and
// Play (improvising over a loop). Each part sets the page up; a clock counts it down; nothing switches by itself
// in the middle of playing. Sessions are logged, and mastered songs come back when they are due.
//
// Loaded last and uses the helpers of app.js, practice.js and lead.js.
"use strict";

const session = { parts: null, i: 0, endsAt: 0, clock: null, startedAt: null, log: [], rang: false, loopBars: null, due: [], dueFor: "" };

const PART_WORDS = {
  hands: ["Hands", "the scale of tonight's song, evenly"],
  comp: ["Comp", "one left-hand pattern, over and over, until it runs by itself"],
  tune: ["Tune", "trouble spots first, then a new bit, then play it through"],
  play: ["Play", "improvise over the loop"],
};

// Does the song have chord names, as the recipe leaves it? Without them there is nothing to comp or solo over.
function hasChords() {
  try { return JSON.parse(state.web.lead_choices()).chords > 0; } catch (e) { return false; }
}

// Eight bars to loop for Comp and Play: from the first bar that has a chord.
function loopRange(out) {
  const first = out.notes.find((n) => n[4].startsWith("left"));
  const from = first ? Listen.barAt(out, first[0]) : 1;
  return { from, to: Math.min(out.bars.length, from + 7) };
}

function setBars(from, to, loop) {
  $("from-bar").value = from;
  $("to-bar").value = to || "";
  $("loop").checked = !!loop;
  markBars();
}

function setHear(value) {
  $("hear").value = value;
  $("hear").dispatchEvent(new Event("change"));
}

async function enterPart(i) {
  const s = session;
  if (!s.parts) return;
  if (coach.wait) stopWait(false);
  if (player.run) player.run.finished = true;
  stopPlayback();
  s.i = i;
  s.rang = false;
  const { part, minutes } = s.parts[i];
  s.endsAt = Date.now() + minutes * 60000;
  $("session-tune").hidden = part !== "tune";
  let say = "";
  if (part === "hands") {
    await setView("scale");
    setBars(1, "", true);
    $("count-in").checked = true;
    setHear("none");
    say = "Play the scale with the click, one hand and then both. Slow enough to keep every note even. Press Play.";
  } else if (part === "comp") {
    const pattern = $("lead-pattern").value === "roots" ? "root_fifth" : $("lead-pattern").value;
    // The Accompaniment with this left-hand pattern; the page plays the tune (as a guide) and the right hand.
    $("sing-guide").checked = true;
    await setView("sing", { "lead-pattern": pattern });
    s.loopBars = loopRange(state.result);
    setBars(s.loopBars.from, s.loopBars.to, true);
    setHear("right");            // the page plays the right hand and the tune; the left hand is yours, and is what is listened to
    say = `The left hand alone, bars ${s.loopBars.from} to ${s.loopBars.to}, over and over. The page plays the tune and the right hand. Keep going until you can look away from your hand.`;
  } else if (part === "tune") {
    await setView(state.arranged && !state.arranged.empty ? "full" : "sing");
    setHear("none");
    setBars(1, "", false);
    say = "The song itself. Start with the trouble spots, then learn a new bit, then play it through once.";
  } else {
    const pattern = $("lead-pattern").value === "roots" ? "root_fifth" : $("lead-pattern").value;
    await setView("solo", { "lead-pattern": pattern });
    s.loopBars = s.loopBars || loopRange(state.result);
    setBars(s.loopBars.from, s.loopBars.to, true);
    const step = Number($("solo-step").value);
    if ([6, 8, 9, 10, 11].includes(step)) {
      await run();               // the calls start at the loop's first bar
      setHear("both");           // the page plays the calls and the left hand
      say = `Trade phrases over bars ${s.loopBars.from} to ${s.loopBars.to}: the page calls for two bars, you answer for two.`;
    } else {
      setHear("left");           // the page comps to begin with; take the left hand over when it is ready
      say = `Improvise over bars ${s.loopBars.from} to ${s.loopBars.to}${step === 5 ? ", decorating the tune" : ""}. The page plays the left hand: take it over (The page plays: neither) when you are ready.`;
    }
  }
  s.say = say;
  drawSession();
}

function clockText(ms) {
  const left = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

function drawSession() {
  const s = session;
  $("session-card").hidden = !s.parts;
  $("session-go").textContent = s.parts ? "Start again" : "Start a session";
  if (!s.parts) return;
  const list = $("session-parts");
  list.replaceChildren(...s.parts.map((p, i) => el("li", { class: i === s.i ? "now" : i < s.i ? "done" : "" },
    el("strong", { text: PART_WORDS[p.part][0] }), ` ${p.minutes} min: ${PART_WORDS[p.part][1]}`)));
  const left = s.endsAt - Date.now();
  const last = s.i === s.parts.length - 1;
  $("session-now").replaceChildren(el("span", { class: "clock", text: clockText(left) }), " ",
    left <= 0 ? (last ? "Time is up. End the session when this pass is done." : `Time for the next part: ${PART_WORDS[s.parts[s.i + 1].part][0]}.`) : s.say);
  $("session-next").hidden = last;
  if (s.parts[s.i].part === "tune") {
    const doc = coach.doc || emptyProgress();
    const open = doc.spots.filter((x) => !x.done);
    const bit = state.result ? Listen.newBit(doc, state.result.bars.length) : null;
    $("tune-spots").textContent = open.length ? `Drill ${spotName(open[0]).toLowerCase()} (${open.length} spot${open.length === 1 ? "" : "s"})` : "No trouble spots";
    $("tune-spots").disabled = !open.length;
    $("tune-new").textContent = bit ? `A new bit: bars ${bit.from}–${bit.to}` : "No new bars left";
    $("tune-new").disabled = !bit;
  }
}

function sessionTick() {
  const s = session;
  if (!s.parts) return;
  if (!s.rang && Date.now() >= s.endsAt) {
    s.rang = true;
    try { if (player.ctx && player.ctx.state === "running") { strike(84, player.ctx.currentTime, 0.5, 0.12); strike(88, player.ctx.currentTime + 0.18, 0.7, 0.12); } } catch (e) { /* silent */ }
  }
  drawSession();
}

async function startSession() {
  if (!state.result) return;
  wakeSound();
  const minutes = Math.min(90, Math.max(4, Math.round(Number($("session-min").value) || 15)));
  $("session-min").value = minutes;
  try { localStorage.setItem("arranger.session-min", String(minutes)); } catch (e) { /* no storage here */ }
  session.parts = Listen.sessionPlan(minutes, hasChords());
  session.startedAt = new Date().toISOString();
  session.loopBars = null;
  clearInterval(session.clock);
  session.clock = setInterval(sessionTick, 1000);
  await enterPart(0);
}

function endSession() {
  const s = session;
  if (!s.parts) return;
  clearInterval(s.clock);
  const planned = s.parts.reduce((sum, p) => sum + p.minutes, 0);
  const spent = Math.max(1, Math.round((Date.now() - Date.parse(s.startedAt)) / 60000));
  logSession({ at: s.startedAt, day: today(), song: state.meta.title || state.filename || "", planned, minutes: spent, parts: s.i + 1, of: s.parts.length });
  s.parts = null;
  drawSession();
  drawWeek();
}

// ---------------------------------------------------------------- the log

async function loadLog() {
  let log = [];
  try { log = JSON.parse(localStorage.getItem("arranger.sessions") || "[]"); } catch (e) { /* none */ }
  if (state.shelf.db) {
    try {
      const kept = (await state.shelf.db.doc("coach/sessions").get()).data();
      if (kept && Array.isArray(kept.list)) log = kept.list;
    } catch (e) { /* this browser's list stands */ }
  }
  session.log = log;
  drawWeek();
}

// The log travels in the song's zip: out as it is, in added to this browser's.
hooks.sessionLog = () => session.log.slice();
hooks.sessionsIn = (list) => {
  session.log = Listen.mergeLog(session.log, Array.isArray(list) ? list : []);
  try { localStorage.setItem("arranger.sessions", JSON.stringify(session.log)); } catch (e) { /* no storage here */ }
  if (state.shelf.db) shelfWrite(() => state.shelf.db.doc("coach/sessions").set({ list: session.log, updated: new Date().toISOString() }));
  drawWeek();
};

function logSession(entry) {
  session.log = [...session.log, entry].slice(-120);
  try { localStorage.setItem("arranger.sessions", JSON.stringify(session.log)); } catch (e) { /* no storage here */ }
  if (state.shelf.db) shelfWrite(() => state.shelf.db.doc("coach/sessions").set({ list: session.log, updated: new Date().toISOString() }));
}

function drawWeek() {
  const now = today();
  const days = new Set(session.log.filter((x) => { const d = Math.round((Date.parse(now + "T12:00:00Z") - Date.parse(x.day + "T12:00:00Z")) / 86400000); return d >= 0 && d < 7; }).map((x) => x.day));
  $("session-week").textContent = session.log.length ? `Sessions in the last 7 days: on ${days.size} of them.` : "";
}

// ---------------------------------------------------------------- old songs coming back

// Look through the shelf for mastered songs that are due again. Only the full score's practice counts.
async function findDue() {
  const db = state.shelf.db;
  if (!db) { await findDueHere(); return; }
  const key = state.shelf.songs.map((x) => x.id).join(",") + "|" + today();
  if (key === session.dueFor) return;
  session.dueFor = key;
  const found = [];
  for (const song of state.shelf.songs) {
    try {
      const snap = await db.collection(`${SHELF}/${song.id}/practice`).get();
      for (const d of snap.docs) {
        if (d.id.includes("--")) continue;
        const state_ = Listen.due(d.data(), coach.settings.days, today());
        if (state_.due) { found.push({ id: song.id, title: song.title || song.id, since: state_.since }); break; }
      }
    } catch (e) { /* this song is skipped */ }
  }
  session.due = found;
  drawDue();
}

// Where there is no shelf: songs whose practice is in this browser (played here, or brought in a zip). The song
// itself is not kept here, so the button asks for its file.
async function findDueHere() {
  if (!hooks.practiceHere) return;
  const key = (state.filename || "") + "|" + today();
  if (key === session.dueFor) return;
  session.dueFor = key;
  const found = [];
  for (const [file, docs] of Object.entries(await hooks.practiceHere())) {
    if (file === state.filename) continue;
    for (const doc of docs) {
      const d = Listen.due(doc, coach.settings.days, today());
      if (d.due) { found.push({ file, title: file.replace(/\.[^.]+$/, ""), since: d.since }); break; }
    }
  }
  session.due = found;
  drawDue();
}

function drawDue() {
  const list = $("due-songs");
  list.replaceChildren(...session.due.filter((d) => d.file ? d.file !== state.filename : d.id !== state.shelf.song).map((d) =>
    el("li", {}, el("span", { text: `Due to come back: ${d.title} (last played ${d.since} days ago)` }),
      d.file
        ? el("button", { class: "btn small", type: "button", text: "Open its file…", title: "Open the song's zip (or its score) with Open a score…", onclick: () => $("file-original").click() })
        : el("button", { class: "btn small", type: "button", text: "Open", onclick: () => openFromShelf(d.id) }))));
}

// ---------------------------------------------------------------- wiring

$("session-go").addEventListener("click", startSession);
$("session-next").addEventListener("click", () => { if (session.parts && session.i < session.parts.length - 1) enterPart(session.i + 1); });
$("session-end").addEventListener("click", endSession);
$("tune-spots").addEventListener("click", () => { const open = (coach.doc || emptyProgress()).spots.filter((x) => !x.done); if (open.length) startDrill(open[0]); });
$("tune-new").addEventListener("click", () => {
  const bit = Listen.newBit(coach.doc || emptyProgress(), state.result.bars.length);
  if (!bit) return;
  if (player.run) player.run.finished = true;
  stopPlayback();
  setBars(bit.from, bit.to, true);
  setSpeed(70);
  listenSay(`Bars ${bit.from} to ${bit.to}, slowly, over and over. Try Wait for me first if the notes are new.`);
});
$("tune-through").addEventListener("click", () => {
  if (player.run) player.run.finished = true;
  stopPlayback();
  setBars(1, "", false);
  setSpeed(100);
  listenSay("The whole song at full speed. Keep going whatever happens: a clean play counts towards mastered.");
});

hooks.practiceDrawn = () => { if (session.parts) drawSession(); drawDue(); };
const songBefore = hooks.song;
let logLoadedFrom = "";
hooks.song = () => {
  if (songBefore) songBefore();
  const from = state.shelf.db ? "shelf" : "here";
  if (from !== logLoadedFrom) { logLoadedFrom = from; loadLog(); }
  findDue();
};

try { const kept = Number(localStorage.getItem("arranger.session-min")); if (kept) $("session-min").value = kept; } catch (e) { /* no storage here */ }
loadLog();
