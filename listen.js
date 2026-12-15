// Listening: what Tim played against what the score asks for. No page and no sound in here, only the
// sums, so the same code is checked from the command line (tests/listen-test.mjs) and used by the page.
//
// Times are in quarter notes, as in the page's own note list: out.notes = [start, length, pitch, staccato, voice]
// and out.bars = [start, length, beat]. A voice is "right.1", "left.1" and so on.
"use strict";

const Listen = (() => {
  // The numbers behind the marks, in one place so they are easy to find and change.
  const RULES = {
    together: 0.02,       // notes starting within this many quarter notes are struck together
    windowBeats: 0.45,    // a played note counts for a written one if it is within this share of a beat…
    windowMin: 0.12,      // …but never less than this many seconds
    windowMax: 0.35,      // …and never more than this
    timingBeats: 0.15,    // a bar is rushing or dragging when it is off by this share of a beat on average…
    timingMin: 60,        // …but never less than this many milliseconds
    apart: 70,            // hands are "not together" when they land this many milliseconds apart
    drillStart: 60,       // a trouble spot starts at this speed (percent)
    drillStep: 10,        // and goes up by this much…
    drillClean: 2,        // …after this many clean times round in a row
    drillBack: 3,         // after this many misses in a row it goes down a step
    drillSlowest: 40,
  };

  const handOf = (voice) => (String(voice).startsWith("left") ? "left" : "right");

  function barAt(out, q) {
    const bars = out.bars;
    let lo = 0, hi = bars.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (bars[mid][0] <= q + 1e-6) lo = mid; else hi = mid - 1;
    }
    return lo + 1;
  }

  function range(out, from, to) {
    return { startQ: out.bars[from - 1][0], endQ: out.bars[to - 1][0] + out.bars[to - 1][1] };
  }

  // What should be struck, moment by moment, in bars from..to for the hands listened to.
  // Each moment: { q, bar, notes: [{pitch, hand}] }, a pitch once even if both hands have it.
  function moments(out, from, to, hands) {
    const { startQ, endQ } = range(out, from, to);
    const list = [];
    for (const [start, , pitch, , voice] of out.notes) {
      if (start < startQ - 1e-6 || start >= endQ - 1e-6) continue;
      const hand = handOf(voice);
      if (hands !== "both" && hand !== hands) continue;
      let m = list.length ? list[list.length - 1] : null;
      if (!m || start - m.q > RULES.together) { m = { q: start, bar: barAt(out, start), notes: [] }; list.push(m); }
      if (!m.notes.some((n) => n.pitch === pitch)) m.notes.push({ pitch, hand });
    }
    return list;
  }

  // One pass played along with the click, marked bar by bar.
  //   opts   { from, to, hands, spq, freeFrom }  spq: seconds per quarter note at the speed played. hands may be "none".
  //                                              freeFrom: notes from this pitch up are free (an improvising right hand)
  //   played [{ q, pitch, loud }]                where each note Tim struck fell, in quarter notes
  // Returns { bars: {n: {...}}, marked: [n…], total, lagMs, matched, hits: [{q, bar, hand, ms, loud}],
  //           slips: [{bar, q, written, played}] }   written or played is null for a note left out or an extra one.
  function score(out, opts, played) {
    const { from, to, hands, spq } = opts;
    const { startQ, endQ } = range(out, from, to);
    const moms = moments(out, from, to, hands);
    const bars = {};
    for (let b = from; b <= to; b++) bars[b] = { expected: 0, missed: 0, extra: 0, offsets: [], apart: [], marks: [] };
    const beatSec = (b) => out.bars[b - 1][2] * spq;
    const windowSec = (b) => Math.min(RULES.windowMax, Math.max(RULES.windowMin, RULES.windowBeats * beatSec(b)));

    const pool = played
      .filter((p) => p.q >= startQ - RULES.windowMax / spq && p.q < endQ)
      .map((p) => ({ ...p, used: false }))
      .sort((a, b) => a.q - b.q);
    let matched = 0;
    const hits = [], missing = [], extras = [];
    for (const m of moms) {
      const w = windowSec(m.bar);
      const landed = { left: null, right: null };
      let sum = 0, got = 0;
      for (const n of m.notes) {
        bars[m.bar].expected++;
        let best = null;
        for (const p of pool) {
          if (p.used || p.pitch !== n.pitch) continue;
          const d = Math.abs(p.q - m.q) * spq;
          if (d <= w && (!best || d < best.d)) best = { p, d };
        }
        if (!best) { bars[m.bar].missed++; missing.push({ bar: m.bar, q: m.q, pitch: n.pitch }); continue; }
        best.p.used = true;
        matched++;
        const ms = (best.p.q - m.q) * spq * 1000;
        sum += ms; got++;
        if (landed[n.hand] === null || ms < landed[n.hand]) landed[n.hand] = ms;
        hits.push({ q: m.q, bar: m.bar, hand: n.hand, ms, loud: best.p.loud || 0 });
      }
      if (got) bars[m.bar].offsets.push(sum / got);
      if (landed.left !== null && landed.right !== null) bars[m.bar].apart.push(Math.abs(landed.left - landed.right));
    }
    for (const p of pool) {
      if (p.used || p.q < startQ - 1e-6) continue;   // a note before the start that fits nothing is not counted
      if (opts.freeFrom !== undefined && p.pitch >= opts.freeFrom) continue;   // the free hand is judged elsewhere
      const bar = Math.min(to, Math.max(from, barAt(out, Math.max(p.q, startQ))));
      bars[bar].extra++;
      extras.push({ bar, q: Math.max(p.q, startQ), pitch: p.pitch, paired: false });
    }

    // How each bar went wrong, note by note. A written note that was not struck and a stray key struck close to
    // it in time are one slip: that key was played in its place.
    const slips = [];
    // First: the right key, struck too late or too early to count (outside the window, within a beat). That is
    // one slip, "late" or "early", not a note left out and an extra one.
    for (const miss of missing) {
      let best = null;
      for (const x of extras) {
        if (x.paired || x.pitch !== miss.pitch) continue;
        const d = Math.abs(x.q - miss.q) * spq;
        if (d <= beatSec(miss.bar) && (!best || d < best.d)) best = { x, d };
      }
      if (best) {
        best.x.paired = true;
        miss.done = true;
        slips.push({ bar: miss.bar, q: miss.q, written: miss.pitch, played: miss.pitch, when: best.x.q > miss.q ? "late" : "early" });
      }
    }
    for (const miss of missing) {
      if (miss.done) continue;
      const w = windowSec(miss.bar);
      let best = null;
      for (const x of extras) {
        if (x.paired) continue;
        const d = Math.abs(x.q - miss.q) * spq;
        if (d <= w && (!best || d < best.d)) best = { x, d };
      }
      if (best) best.x.paired = true;
      slips.push({ bar: miss.bar, q: miss.q, written: miss.pitch, played: best ? best.x.pitch : null });
    }
    for (const x of extras) if (!x.paired) slips.push({ bar: x.bar, q: x.q, written: null, played: x.pitch });
    slips.sort((a, b) => a.q - b.q);
    for (const sl of slips) bars[sl.bar].slips = (bars[sl.bar].slips || 0) + 1;

    // The whole pass a little early or late is most often the loudspeakers or the cable, not the playing:
    // it is taken out before the bars are judged, and said in words.
    const all = [];
    for (let b = from; b <= to; b++) all.push(...bars[b].offsets);
    all.sort((a, b) => a - b);
    const lagMs = all.length ? all[Math.floor(all.length / 2)] : 0;

    const marked = [];
    for (let b = from; b <= to; b++) {
      const bar = bars[b];
      if (bar.missed || bar.extra) bar.marks.push("wrong");
      if (bar.offsets.length >= 2) {
        const mean = bar.offsets.reduce((s, x) => s + x, 0) / bar.offsets.length - lagMs;
        const limit = Math.max(RULES.timingMin, RULES.timingBeats * beatSec(b) * 1000);
        bar.offMs = Math.round(mean);
        if (mean < -limit) bar.marks.push("rushing");
        else if (mean > limit) bar.marks.push("dragging");
      }
      if (bar.apart.length) {
        const wide = bar.apart.filter((x) => x > RULES.apart).length;
        if (wide >= Math.max(1, Math.ceil(bar.apart.length / 2))) bar.marks.push("apart");
      }
      delete bar.offsets; delete bar.apart;
      if (bar.marks.length) marked.push(b);
    }
    return { bars, marked, total: to - from + 1, lagMs: Math.round(lagMs), matched, hits, slips };
  }

  // How even one hand's notes were, from a pass's hits: in time and in loudness.
  //   spread: most gaps between notes were within this many ms of even;  worst: the biggest hitch, {ms, q} (ms > 0: late)
  //   soft, loud: the softest and loudest note (1 to 127);  uneven: the loudness wanders noticeably
  function evenness(hits, hand) {
    const mine = hits.filter((h) => h.hand === hand).sort((a, b) => a.q - b.q);
    if (mine.length < 4) return null;
    const devs = [];
    let worst = { ms: 0, q: mine[0].q }, most = 0;
    for (let i = 1; i < mine.length; i++) {
      const dev = mine[i].ms - mine[i - 1].ms;
      devs.push(Math.abs(dev));
      // One late note makes two uneven gaps, the one into it and the one out of it: the first is the hitch.
      if (Math.abs(dev) > most + 0.5) { most = Math.abs(dev); worst = { ms: Math.round(dev), q: mine[i].q }; }
    }
    devs.sort((a, b) => a - b);
    const louds = mine.map((h) => h.loud).filter((v) => v > 0);
    const mean = louds.reduce((s, v) => s + v, 0) / Math.max(1, louds.length);
    const sd = Math.sqrt(louds.reduce((s, v) => s + (v - mean) * (v - mean), 0) / Math.max(1, louds.length));
    return { spread: Math.round(devs[Math.floor(devs.length * 0.8)]), worst, soft: louds.length ? Math.min(...louds) : 0,
             loud: louds.length ? Math.max(...louds) : 0, uneven: sd > 14 };
  }

  // The improvising hand over a solo loop: how many notes, how many outside the safe notes (and in which bars),
  // and on how many strong beats (the first and middle of each bar) a note of the chord was struck.
  //   solo   { pcs: [safe pitch classes], chords: [[start, name, [pitch classes]]], split }
  function soloStats(out, solo, opts, played) {
    const { from, to, spq } = opts;
    const { startQ, endQ } = range(out, from, to);
    const mine = played.filter((p) => p.pitch >= solo.split && p.q >= startQ - 0.25 && p.q < endQ);
    const stats = { total: mine.length, outside: 0, outsideBars: {}, strong: 0, landed: 0 };
    const chordAt = (q) => { let found = null; for (const c of solo.chords) { if (c[0] <= q + 1e-6) found = c; else break; } return found; };
    // Step 7: a note is judged by the scale of the chord sounding when it was struck (a little early counts for
    // the chord it leads into).
    const safeAt = (q) => { if (!solo.by_chord) return solo.pcs; const c = chordAt(q + 0.12); return c && c[3] ? c[3] : solo.pcs; };
    // Step 8: a note outside the scale, off the beat, that moves by a half or whole step to a chord note is a
    // passing note: counted as such, never as outside. One on a beat, or that goes nowhere, is "left hanging".
    stats.passing = 0; stats.resolved = 0;
    const sorted = solo.passing_ok ? [...mine].sort((a, b) => a.q - b.q) : [];
    const onBeat = (q) => { const b = out.bars[barAt(out, q) - 1]; const off = (q - b[0]) % b[2]; return Math.min(off, b[2] - off) * spq <= 0.09; };
    for (const p of mine) {
      if (safeAt(p.q).includes(p.pitch % 12)) continue;
      if (solo.passing_ok) {
        const c = chordAt(p.q + 0.12);
        if (c && c[4] === p.pitch % 12) continue;                      // the bebop passing note belongs to the scale
        stats.passing++;
        const i = sorted.indexOf(p), next = sorted[i + 1];
        const nc = next && chordAt(next.q + 0.12);
        if (!onBeat(p.q) && next && next.q - p.q <= 1.01 && Math.abs(next.pitch - p.pitch) <= 2 && nc && nc[2].includes(next.pitch % 12)) stats.resolved++;
        continue;
      }
      stats.outside++;
      const b = Math.min(to, Math.max(from, barAt(out, Math.max(p.q, startQ))));
      stats.outsideBars[b] = (stats.outsideBars[b] || 0) + 1;
    }
    for (let b = from; b <= to; b++) {
      const [start, length, beat] = out.bars[b - 1];
      const beats = Math.round(length / beat);
      const strong = beats >= 4 && beats % 2 === 0 ? [start, start + length / 2] : [start];
      const near = Math.max(0.12, 0.3 * beat * spq);
      for (const q of strong) {
        const chord = chordAt(q);
        if (!chord) continue;
        stats.strong++;
        if (mine.some((p) => Math.abs(p.q - q) * spq <= near && chord[2].includes(p.pitch % 12))) stats.landed++;
      }
    }
    return stats;
  }

  // Steps 10 and 11: how long Tim may stay outside, starting at time q. "auto" follows the song: over a chord of two
  // bars or more, a bar; over a chord of a bar, two beats; where chords change faster, until the next strong beat.
  // In every case back by the time the chord changes. The other choices are fixed ("chord": until it changes).
  //   returns { q: quarter notes allowed, words }
  function outsideAllowed(out, solo, q, choice) {
    const chordAt = (t) => { let found = null; for (const c of solo.chords) { if (c[0] <= t + 1e-6) found = c; else break; } return found; };
    const c = chordAt(q), bar = out.bars[barAt(out, q) - 1];
    const [bStart, barLen, pulse] = bar;
    const left = c ? Math.max(pulse / 2, c[0] + (c[7] || barLen) - q) : barLen;
    const beats = (n) => `${n} beat${n === 1 ? "" : "s"}`;
    if (choice === "beat") return { q: pulse, words: "a beat" };
    if (choice === "2beats") return { q: 2 * pulse, words: beats(2) };
    if (choice === "bar") return { q: barLen, words: "a bar" };
    if (choice === "2bars") return { q: 2 * barLen, words: "two bars" };
    if (choice === "chord") return { q: left, words: "the chord change" };
    const len = c ? c[7] || 0 : 0;
    let q2, words;
    if (len >= 2 * barLen - 1e-6) { q2 = barLen; words = "a bar"; }
    else if (len >= barLen - 1e-6) { q2 = 2 * pulse; words = beats(2); }
    else {
      const n = Math.round(barLen / pulse), strong = n >= 4 && n % 2 === 0 ? [bStart, bStart + barLen / 2, bStart + barLen] : [bStart, bStart + barLen];
      q2 = Math.max(pulse / 2, Math.min(...strong.filter((t) => t > q + 1e-6)) - q); words = "the next strong beat";
    }
    if (left < q2 - 1e-6) { q2 = left; words = "the chord change"; }
    return { q: q2, words };
  }

  // Steps 10 and 11: each time the right hand leaves home (the pentatonic and the chord's notes), did it come back in
  // time? A trip starts at the first note off home and ends at the next note at home.
  function outsideStats(out, solo, opts, played, choice) {
    const { from, to } = opts;
    const { startQ, endQ } = range(out, from, to);
    const chordAt = (t) => { let found = null; for (const c of solo.chords) { if (c[0] <= t + 1e-6) found = c; else break; } return found; };
    const mine = played.filter((p) => p.pitch >= solo.split && p.q >= startQ - 0.25 && p.q < endQ).sort((a, b) => a.q - b.q);
    const home = (p) => { const c = chordAt(p.q + 0.12); return !c || (c[3] || solo.pcs).includes(p.pitch % 12); };
    const stats = { trips: 0, back: 0, late: [] };
    for (let i = 0; i < mine.length; i++) {
      if (home(mine[i]) || (i > 0 && !home(mine[i - 1]))) continue;      // not the first note of a trip
      stats.trips++;
      const allowed = outsideAllowed(out, solo, mine[i].q, choice).q;
      const backAt = mine.slice(i + 1).find(home);
      if (backAt && backAt.q - mine[i].q <= allowed + 0.25) stats.back++;
      else stats.late.push(barAt(out, Math.max(mine[i].q, startQ)));
    }
    return stats;
  }

  // Step 5, decorating the tune: did it come through? A main note of the tune (one on a beat) counts when its key,
  // in any octave, was struck within half a beat of it. Every other note is a decoration, and free.
  function tuneStats(out, solo, opts, played) {
    const { from, to } = opts;
    const { startQ, endQ } = range(out, from, to);
    const mine = played.filter((p) => p.pitch >= solo.split && p.q >= startQ - 1 && p.q < endQ);
    const used = new Set();
    const stats = { main: 0, kept: 0, decorations: 0, lostBars: {} };
    for (const [q, pc] of solo.tune || []) {
      if (q < startQ - 1e-6 || q >= endQ - 1e-6) continue;
      stats.main++;
      const half = out.bars[barAt(out, q) - 1][2] / 2;
      const hit = mine.findIndex((p, i) => !used.has(i) && p.pitch % 12 === pc && Math.abs(p.q - q) <= half + 1e-6);
      if (hit >= 0) { used.add(hit); stats.kept++; }
      else { const b = barAt(out, q); stats.lostBars[b] = (stats.lostBars[b] || 0) + 1; }
    }
    stats.decorations = mine.length - used.size;
    return stats;
  }

  // Step 6, trading phrases: for each call in the loop, was it answered (two notes or more in the answer's bars),
  // and how many notes fell in the page's own bars.
  function tradeStats(out, solo, opts, played) {
    const { from, to } = opts;
    const { startQ, endQ } = range(out, from, to);
    const mine = played.filter((p) => p.pitch >= solo.split);
    const stats = { calls: 0, answered: 0, over: 0 };
    for (const [call, answer, end] of solo.calls || []) {
      if (call < startQ - 1e-6 || answer >= endQ - 1e-6) continue;   // the answer must fall inside the loop
      stats.calls++;
      if (mine.filter((p) => p.q >= answer - 0.25 && p.q < Math.min(end, endQ)).length >= 2) stats.answered++;
      stats.over += mine.filter((p) => p.q >= call + 0.25 && p.q < answer - 0.25).length;
    }
    return stats;
  }

  // "Wait for me": the place moves on only when the right notes have been struck.
  function waiter(moms) {
    const w = {
      i: 0, moms, wrong: {}, need: new Set(moms.length ? moms[0].notes.map((n) => n.pitch) : []),
      get done() { return w.i >= moms.length; },
      get now() { return moms[w.i] || null; },
      // Returns "moved" (the moment is complete), "part" (right note, more to come), "again" (a note of this
      // moment struck twice), "wrong", or "done".
      press(pitch) {
        if (w.done) return "done";
        if (w.need.has(pitch)) {
          w.need.delete(pitch);
          if (w.need.size) return "part";
          w.i++;
          w.need = new Set(w.done ? [] : moms[w.i].notes.map((n) => n.pitch));
          return "moved";
        }
        if (w.now.notes.some((n) => n.pitch === pitch)) return "again";
        w.wrong[w.now.bar] = (w.wrong[w.now.bar] || 0) + 1;
        return "wrong";
      },
      result(from, to) {
        const bars = {}, marked = [];
        for (let b = from; b <= to; b++) {
          bars[b] = { extra: w.wrong[b] || 0, missed: 0, marks: w.wrong[b] ? ["wrong"] : [] };
          if (w.wrong[b]) marked.push(b);
        }
        return { bars, marked, total: to - from + 1, lagMs: 0, matched: 0 };
      },
    };
    return w;
  }

  // A key's name as the page writes notes elsewhere: C4 is middle C.
  const KEY_NAMES = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];
  function pitchName(pitch) { return KEY_NAMES[((pitch % 12) + 12) % 12] + (Math.floor(pitch / 12) - 1); }

  // The same key in another octave: "2 octaves too low". Null when it is a different key.
  function octaveWords(played, written) {
    const d = written - played;
    if (!d || d % 12) return null;
    const n = Math.abs(d) / 12;
    return `${n === 1 ? "an octave" : n + " octaves"} too ${d > 0 ? "low" : "high"}`;
  }

  // One slip in words: "beat 3: G4 played where A4 is written".
  function slipText(out, sl) {
    const [start, , pulse] = out.bars[sl.bar - 1];
    const where = "beat " + (Math.floor((sl.q - start) / pulse + 1e-6) + 1);
    if (sl.written === null) return `${where}: an extra ${pitchName(sl.played)}`;
    if (sl.played === null) return `${where}: ${pitchName(sl.written)} left out`;
    if (sl.when) return `${where}: ${pitchName(sl.written)} ${sl.when}`;
    const oct = octaveWords(sl.played, sl.written);
    if (oct) return `${where}: ${pitchName(sl.played)} played, the right note ${oct} (${pitchName(sl.written)} is written)`;
    return `${where}: ${pitchName(sl.played)} played where ${pitchName(sl.written)} is written`;
  }

  // How many notes went wrong in a bar, for its label on the score.
  function wrongCount(bar) { return bar.slips || Math.max(bar.missed || 0, bar.extra || 0); }

  // What Wait for me is still waiting for at its place, in words: "right hand A4; left hand D3, A3".
  function waitingFor(w) {
    if (!w.now) return "";
    const said = [];
    for (const hand of ["right", "left"]) {
      const left = w.now.notes.filter((n) => n.hand === hand && w.need.has(n.pitch)).map((n) => n.pitch).sort((a, b) => a - b);
      if (left.length) said.push(hand + " hand " + left.map(pitchName).join(", "));
    }
    return said.join("; ");
  }

  // A clean play, for "mastered": the whole song, both hands, full speed, not stopped, and no more than
  // about one bar in `oneIn` marked.
  function allowed(total, oneIn) { return Math.round(total / Math.max(1, oneIn)); }
  function cleanPlay(result, how, settings) {
    if (!how.wholeSong) return { clean: false, why: "only the whole song counts" };
    if (how.stopped) return { clean: false, why: "it was stopped before the end" };
    if (how.hands !== "both") return { clean: false, why: "both hands count, not one" };
    if (how.speed < 100) return { clean: false, why: "only full speed counts" };
    const may = allowed(result.total, settings.oneIn);
    if (result.marked.length > may) return { clean: false, why: `${result.marked.length} bars were marked, and ${may} ${may === 1 ? "is" : "are"} allowed` };
    return { clean: true, why: "" };
  }

  // Marked bars that sit side by side become one trouble spot.
  function spotsIn(result) {
    const spots = [];
    for (const b of result.marked) {
      const last = spots[spots.length - 1];
      const marks = result.bars[b].marks;
      if (last && b === last.to + 1) { last.to = b; for (const m of marks) if (!last.why.includes(m)) last.why.push(m); }
      else spots.push({ from: b, to: b, why: marks.slice() });
    }
    return spots;
  }

  // Add newly found spots to the kept list. One that touches a kept spot widens it (and opens it again if it had come clean).
  function mergeSpots(kept, found, day) {
    const list = kept.map((s) => ({ ...s, why: s.why.slice() }));
    for (const f of found) {
      const hit = list.find((s) => f.from <= s.to && f.to >= s.from);
      if (hit) {
        hit.from = Math.min(hit.from, f.from); hit.to = Math.max(hit.to, f.to);
        for (const m of f.why) if (!hit.why.includes(m)) hit.why.push(m);
        if (hit.done) { hit.done = false; hit.speed = RULES.drillStart; hit.streak = 0; hit.misses = 0; }
        hit.seen = day;
      } else list.push({ from: f.from, to: f.to, why: f.why.slice(), speed: RULES.drillStart, streak: 0, misses: 0, done: false, found: day, seen: day });
    }
    // Spots that have grown into each other become one.
    list.sort((a, b) => a.from - b.from);
    const out = [];
    for (const s of list) {
      const last = out[out.length - 1];
      if (last && s.from <= last.to && !last.done && !s.done) {
        last.to = Math.max(last.to, s.to);
        for (const m of s.why) if (!last.why.includes(m)) last.why.push(m);
        last.speed = Math.min(last.speed, s.speed);
      } else out.push(s);
    }
    return out;
  }

  // One time round a trouble spot: slow to start, faster as it comes clean. Changes the spot; says what happened.
  function drillStep(spot, clean) {
    if (clean) {
      spot.misses = 0;
      spot.streak = (spot.streak || 0) + 1;
      if (spot.streak < RULES.drillClean) return "clean";
      spot.streak = 0;
      if (spot.speed >= 100) { spot.done = true; return "done"; }
      spot.speed = Math.min(100, spot.speed + RULES.drillStep);
      return "faster";
    }
    spot.streak = 0;
    spot.misses = (spot.misses || 0) + 1;
    if (spot.misses >= RULES.drillBack && spot.speed > RULES.drillSlowest) {
      spot.misses = 0;
      spot.speed = Math.max(RULES.drillSlowest, spot.speed - RULES.drillStep);
      return "slower";
    }
    return "again";
  }

  // ---- Practice from two computers, put together. Nothing is lost, and a day counted on both counts once.
  //   A trouble spot on the same bars on both: the one practised more lately wins (on the same day, the one that
  //   came clean, then the faster). Passes are kept once each, the last 40.
  function mergeProgress(a, b) {
    if (!a) return b || null;
    if (!b) return a;
    const cleanDays = [...new Set([...(a.cleanDays || []), ...(b.cleanDays || [])])].sort();
    const passes = new Map();
    for (const p of [...(a.passes || []), ...(b.passes || [])]) passes.set(`${p.at}|${p.kind}|${p.from}|${p.to}`, p);
    const later = (s, t) => {
      if ((s.seen || "") !== (t.seen || "")) return (s.seen || "") > (t.seen || "");
      if (!!s.done !== !!t.done) return !!s.done;
      return (s.speed || 0) > (t.speed || 0);
    };
    const spots = new Map();
    for (const s of [...(a.spots || []), ...(b.spots || [])]) {
      const k = `${s.from}-${s.to}`;
      if (!spots.has(k) || later(s, spots.get(k))) spots.set(k, s);
    }
    return {
      ...a, ...b,
      label: b.label || a.label || "",
      cleanDays,
      passes: [...passes.values()].sort((p, q) => (p.at < q.at ? -1 : p.at > q.at ? 1 : 0)).slice(-40),
      spots: [...spots.values()].sort((p, q) => p.from - q.from || p.to - q.to),
      reviews: Math.max(a.reviews || 0, b.reviews || 0),
      updated: [a.updated || "", b.updated || ""].sort().pop(),
    };
  }

  // Two logs of sessions put together: each session once, by when it started, the last 120.
  function mergeLog(a, b) {
    const all = new Map();
    for (const x of [...(a || []), ...(b || [])]) all.set(x.at, x);
    return [...all.values()].sort((p, q) => (p.at < q.at ? -1 : p.at > q.at ? 1 : 0)).slice(-120);
  }

  // ---- Sessions.
  // A session sized to the time there is: Hands (the scale), Comp (a left-hand pattern on a loop), Tune (the
  // arrangement) and Play (improvising). Hands is never more than three minutes; the tune gets the most.
  // A song with no chord names has nothing to comp or solo over, so it gets Hands and Tune only.
  function sessionPlan(minutes, hasChords) {
    const total = Math.max(hasChords ? 4 : 2, Math.round(minutes));
    if (!hasChords) {
      const hands = Math.min(3, Math.max(1, Math.round(total * 0.2)));
      return [{ part: "hands", minutes: hands }, { part: "tune", minutes: total - hands }];
    }
    const hands = Math.min(3, Math.max(1, Math.round(total * 0.2)));
    const comp = Math.max(1, Math.round(total * 0.2));
    const play = Math.max(1, Math.round(total * 0.2));
    return [{ part: "hands", minutes: hands }, { part: "comp", minutes: comp }, { part: "tune", minutes: Math.max(1, total - hands - comp - play) }, { part: "play", minutes: play }];
  }

  const daysBetween = (a, b) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400000);

  // Old songs come back. A mastered song is due again after 3 days, then 7, 14 and 30, counted from the day it was
  // last played; each time it is played through when due, the wait grows.
  //   doc: a song's progress ({cleanDays, passes, reviews});  need: clean days for "mastered";  day: today, as 2026-12-11
  const REVIEW_GAPS = [3, 7, 14, 30];
  function due(doc, need, day) {
    const clean = (doc && doc.cleanDays) || [];
    const mastered = clean.length >= need;
    const days = [...clean, ...(((doc && doc.passes) || []).map((p) => p.day))].filter(Boolean).sort();
    if (!mastered || !days.length) return { mastered, due: false, since: null, gap: null };
    const since = daysBetween(days[days.length - 1], day);
    const gap = REVIEW_GAPS[Math.min((doc.reviews || 0), REVIEW_GAPS.length - 1)];
    return { mastered, due: since >= gap, since, gap };
  }

  // The next bars to learn: the four after the furthest bar played so far.
  function newBit(doc, bars) {
    const reached = Math.max(0, ...(((doc && doc.passes) || []).filter((p) => p.kind === "along" || p.kind === "wait").map((p) => p.to || 0)));
    if (reached >= bars) return null;
    return { from: reached + 1, to: Math.min(bars, reached + 4) };
  }

  const WORDS = { wrong: "wrong notes", rushing: "rushing", dragging: "dragging", apart: "hands not together", outside: "outside notes" };

  function barList(bars) {
    // 3, 4, 5, 9 → "bars 3–5 and 9"
    const runs = [];
    for (const b of bars) {
      const last = runs[runs.length - 1];
      if (last && b === last[1] + 1) last[1] = b; else runs.push([b, b]);
    }
    const parts = runs.map(([a, b]) => (a === b ? String(a) : `${a}–${b}`));
    const joined = parts.length > 1 ? parts.slice(0, -1).join(", ") + " and " + parts[parts.length - 1] : parts[0];
    return (bars.length === 1 ? "bar " : "bars ") + joined;
  }

  // What a pass came to, in a sentence or two.
  function say(result, how) {
    const where = how.from === how.to ? `Bar ${how.from}` : `Bars ${how.from} to ${how.to}`;
    const clean = result.total - result.marked.length;
    const parts = [`${where}${how.speed ? ` at ${how.speed}%` : ""}: ${clean} of ${result.total} ${result.total === 1 ? "bar" : "bars"} clean.`];
    for (const key of ["wrong", "rushing", "dragging", "apart"]) {
      const bars = result.marked.filter((b) => result.bars[b].marks.includes(key));
      if (bars.length) parts.push(`${WORDS[key][0].toUpperCase() + WORDS[key].slice(1)} in ${barList(bars)}.`);
    }
    // How the wrong bars went wrong: note by note where it was a slip or two, a count where it was most of the bar.
    if (how.out && result.slips) {
      const wrong = result.marked.filter((b) => result.bars[b].marks.includes("wrong"));
      for (const b of wrong.slice(0, 3)) {
        const mine = result.slips.filter((sl) => sl.bar === b);
        const of = result.bars[b].expected;
        if (mine.length && mine.length <= 3) parts.push(`Bar ${b}, ${mine.length} of ${of} notes: ${mine.map((sl) => slipText(how.out, sl)).join("; ")}.`);
        else if (mine.length) parts.push(`Bar ${b}: ${Math.min(of, mine.length)} of ${of} notes wrong.`);
      }
      if (wrong.length > 3) parts.push("The other bars are marked on the score.");
    }
    if (Math.abs(result.lagMs) >= 40) parts.push(`On the whole about ${Math.abs(result.lagMs)} ms ${result.lagMs > 0 ? "behind" : "ahead of"} the click (taken out before marking).`);
    return parts.join(" ");
  }

  return { RULES, WORDS, REVIEW_GAPS, mergeProgress, mergeLog, sessionPlan, due, newBit, handOf, barAt, moments, pitchName, waitingFor, octaveWords, slipText, wrongCount, score, evenness, soloStats, tuneStats, tradeStats, outsideAllowed, outsideStats, waiter, allowed, cleanPlay, spotsIn, mergeSpots, drillStep, barList, say };
})();

if (typeof module !== "undefined") module.exports = Listen;
