// ---------------------------------------------------------------- Play a line in
//
// Tim plays a line on the keyboard over the bars chosen in the player (a harmony part, say), with the page playing
// along and counting him in. What he plays is snapped to the beat and kept as a line of the song: a "played_line"
// card, first in the recipe, so every other card can use the line, and it travels with the song on the shelf.
// Playing over bars of a line that has them already replaces those bars only.

const PlayIn = {
  recording: false,
  line: "",
  grid: 0.5,
  notes: [],            // { pitch, t0, t1 } on the sound clock
  held: new Map(),      // pitch -> the note still held
  take: null,           // the last take, snapped: { startQ, spq, notes: [{ q, d, pitch }] }
  saved: null,          // the loop and count-in as they were before recording

  // Every line the song has now: those in the file and those played in.
  lineNames() {
    const names = (state.info ? state.info.lines.map((l) => l.name) : []);
    for (const l of (state.result && state.result.lines) || []) if (!names.includes(l.name)) names.push(l.name);
    return names;
  },

  fill() {
    const select = $("playin-line"), was = select.value;
    const names = PlayIn.lineNames();
    select.replaceChildren(el("option", { value: "", text: "a new line…" }), ...names.map((n) => el("option", { value: n, text: n })));
    select.value = names.includes(was) ? was : "";
    $("playin-name").hidden = select.value !== "";
    if (!$("playin-name").value || names.includes($("playin-name").value)) {
      let k = 1;
      while (names.includes(`My line ${k}`)) k++;
      $("playin-name").value = `My line ${k}`;
    }
  },

  say(text) { $("playin-say").textContent = text; },

  start() {
    const out = state.result;
    if (!state.info) { PlayIn.say("Open a song first."); return; }
    if (!out || out.empty) { PlayIn.say("The page needs something to play along with you: add a card first (Add a move, As written or Assign), or start from a recipe."); return; }
    if (!coach.names || !coach.names.length) { PlayIn.say("Connect your keyboard first: Connect my keyboard, at the top."); return; }
    const line = $("playin-line").value || $("playin-name").value.trim();
    if (!line) { PlayIn.say("Give the new line a name."); return; }
    if (player.timer) stopPlayback();
    PlayIn.line = line;
    PlayIn.grid = Number($("playin-grid").value) || 0.5;
    PlayIn.notes = [];
    PlayIn.held.clear();
    PlayIn.saved = { loop: $("loop").checked, countIn: $("count-in").checked };
    $("loop").checked = false;            // one time through
    $("count-in").checked = true;         // a bar to get ready
    PlayIn.recording = true;
    play();
    if (!player.run) { PlayIn.stop(); return; }
    player.run.recording = true;
    $("playin-go").textContent = "Stop";
    PlayIn.say(`Recording ${line}, bars ${player.run.from} to ${player.run.to}. Play after the count-in.`);
  },

  down(pitch, t) {
    if (!PlayIn.recording) return;
    const n = { pitch, t0: t, t1: null };
    PlayIn.notes.push(n);
    PlayIn.held.set(pitch, n);
  },

  up(pitch, t) {
    const n = PlayIn.held.get(pitch);
    if (n) { n.t1 = t; PlayIn.held.delete(pitch); }
  },

  stop() {
    PlayIn.recording = false;
    $("playin-go").textContent = "Record";
    if (PlayIn.saved) { $("loop").checked = PlayIn.saved.loop; $("count-in").checked = PlayIn.saved.countIn; PlayIn.saved = null; }
  },

  // The pass has ended (or was stopped): snap what was played and keep it as the line's card.
  done(run) {
    if (!PlayIn.recording) return;
    const now = player.ctx ? player.ctx.currentTime : 0;
    for (const n of PlayIn.held.values()) n.t1 = now;
    PlayIn.held.clear();
    PlayIn.stop();
    const out = state.result, g = PlayIn.grid;
    const startQ = out.bars[run.from - 1][0], endQ = out.bars[run.to - 1][0] + out.bars[run.to - 1][1];
    const toQ = (t) => run.startQ + (t - run.at) / run.spq;
    const snap = (q) => startQ + Math.round((q - startQ) / g) * g;
    const notes = [];
    for (const n of PlayIn.notes) {
      const q0 = snap(toQ(n.t0));
      if (q0 < startQ || q0 >= endQ - 1e-6) continue;
      const q1 = Math.min(endQ, Math.max(q0 + g, snap(toQ(n.t1 ?? now))));
      notes.push({ q: q0, d: q1 - q0, pitch: n.pitch });
    }
    // The same key struck twice on one grid point is one note.
    const seen = new Set();
    const kept = notes.filter((n) => { const k = n.q.toFixed(4) + ":" + n.pitch; if (seen.has(k)) return false; seen.add(k); return true; });
    if (!kept.length) { PlayIn.say("Nothing was played in those bars. Press Record and try again."); return; }
    PlayIn.take = { startQ, spq: run.spq, notes: kept };
    $("playin-back").hidden = false;
    PlayIn.keep(run.from, run.to, kept);
  },

  keep(from, to, notes) {
    const out = state.result;
    const bars = [];
    for (let b = from; b <= to; b++) bars.push(b);
    const fmt = (x) => String(Math.round(x * 10000) / 10000);
    const inside = (q) => bars.some((b) => out.bars[b - 1][0] <= q + 1e-6 && q < out.bars[b - 1][0] + out.bars[b - 1][1] - 1e-6);
    const words = notes.map((n) => `${fmt(n.q)}:${n.pitch}:${fmt(n.d)}`);
    const moves = state.moves.map((m) => ({ ...m }));
    const i = moves.findIndex((m) => m.move === "played_line" && m.line === PlayIn.line);
    if (i >= 0) {
      // Played over again: the card keeps its notes outside these bars.
      const old = (moves[i].notes || "").split(/\s+/).filter(Boolean).filter((w) => !inside(Number(w.split(":")[0])));
      moves[i] = { ...moves[i], bars: [...new Set([...(moves[i].bars || []), ...bars])].sort((a, b) => a - b), notes: old.concat(words).join(" ") };
    } else {
      moves.unshift({ move: "played_line", line: PlayIn.line, bars, notes: words.join(" ") });   // first, before any card that uses it
    }
    setMoves(moves);
    PlayIn.say(`${PlayIn.line}: ${notes.length} note${notes.length === 1 ? "" : "s"} kept in bar${from === to ? ` ${from}` : `s ${from} to ${to}`}. ` +
      "Play it back to hear it; to hear it in the arrangement, add a card that uses it (Add a move: Assign, or Punch in).");
    PlayIn.fill();
    $("playin-line").value = PlayIn.line;
    $("playin-name").hidden = true;
  },

  // Hear the last take alone, at the speed it was played.
  back() {
    const take = PlayIn.take;
    if (!take) return;
    wakeSound();
    if (!player.ctx) return;
    const t0 = player.ctx.currentTime + 0.3;
    for (const n of take.notes) strike(n.pitch, t0 + (n.q - take.startQ) * take.spq, Math.max(0.15, n.d * take.spq), 0.22);
  },
};

$("playin-go").addEventListener("click", () => {
  wakeSound();
  if (PlayIn.recording) { stopPlayback(); return; }     // stopping ends the take: what was played is kept
  PlayIn.start();
});
$("playin-back").addEventListener("click", () => PlayIn.back());
$("playin-line").addEventListener("change", () => { $("playin-name").hidden = $("playin-line").value !== ""; });
$("playin-line").addEventListener("focus", () => PlayIn.fill());
