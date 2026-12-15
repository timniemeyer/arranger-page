// The Arranger screen. All the music work is done by the same Python code as the command line,
// running inside the browser (Pyodide). This file is the controls, the score display and the playback.
"use strict";

const $ = (id) => document.getElementById(id);
const state = {
  py: null, web: null,          // the Python engine and the arranger.web module
  forms: null,                  // how each move's form is drawn
  info: null,                   // the open Original
  meta: { title: "", subtitle: "", composer: "" },
  moves: [],                    // the recipe
  past: [], future: [],         // for undo and redo
  result: null,                 // what the last run returned
  osmd: null,
  editing: null,                // {index} when a move is being edited, {name} when one is being added
  guess: null,                  // the page's guess at the open song's sections: {file, named, marks, parts, said}
  notNow: {},                   // songs whose guess at the sections Tim put off
  downloads: null,              // the hosting page's save service, if there is one
  fingerings: false,            // whether finger numbers are written on the score
  noteNames: false,             // whether each note head carries its letter name
  sample: null,                 // the hosting page's way to ask Claude, if there is one
  talk: [],                     // what was asked in words and what came back
  pending: null,                // {before} while a suggestion is showing and not yet kept
  asking: null,                 // the way to stop a question that is still being answered
  zip: null,                    // a song opened from a "Download this song" zip: {name, versions: [{name, text}]}
  shelf: { db: null, assets: null, files: null, github: null, songs: [], song: null, version: null, versions: [], writing: Promise.resolve(), timer: null, saved: null },
};

// Places where the listening code (practice.js) is told what the page is doing. Each is optional.
const hooks = {};

// ---------------------------------------------------------------- small helpers

function status(text, kind) {
  const el = $("status");
  el.textContent = text;
  el.className = kind || "";
}

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}

const tick = () => new Promise((r) => setTimeout(r, 30));  // let the page repaint before heavy work

// A small store in the browser so the last Original and recipe come back on the next visit. Best effort only.
const store = {
  db: null,
  async open() {
    try {
      this.db = await new Promise((resolve, reject) => {
        const req = indexedDB.open("arranger", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("kv");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } catch (e) { this.db = null; }
  },
  async get(key) {
    if (!this.db) return null;
    try {
      return await new Promise((resolve, reject) => {
        const req = this.db.transaction("kv").objectStore("kv").get(key);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => reject(req.error);
      });
    } catch (e) { return null; }
  },
  // Every key that starts with `prefix`, e.g. all of one song's practice.
  async keys(prefix) {
    if (!this.db) return [];
    try {
      return await new Promise((resolve, reject) => {
        const req = this.db.transaction("kv").objectStore("kv").getAllKeys(IDBKeyRange.bound(prefix, prefix + "\uffff"));
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    } catch (e) { return []; }
  },
  async del(key) {
    if (!this.db) return;
    try {
      await new Promise((resolve, reject) => {
        const tx = this.db.transaction("kv", "readwrite");
        tx.objectStore("kv").delete(key);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } catch (e) { /* left as it is */ }
  },
  async set(key, value) {
    if (!this.db) return;
    try {
      await new Promise((resolve, reject) => {
        const tx = this.db.transaction("kv", "readwrite");
        tx.objectStore("kv").put(value, key);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } catch (e) { /* the session simply will not be remembered */ }
  },
};

// ---------------------------------------------------------------- starting up

// Build a plain (uncompressed) zip in memory from {path: text}. Python reads its standard library from a zip.
function zipFromTexts(files) {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  const crc32 = (bytes) => {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const enc = new TextEncoder();
  const entries = Object.entries(files).map(([path, text]) => ({ name: enc.encode(path), data: typeof text === "string" ? enc.encode(text) : text }));
  let size = 22;
  for (const e of entries) size += 30 + e.name.length + e.data.length + 46 + e.name.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  let at = 0;
  for (const e of entries) {
    e.offset = at;
    e.crc = crc32(e.data);
    view.setUint32(at, 0x04034b50, true); view.setUint16(at + 4, 20, true); view.setUint16(at + 6, 0x0800, true);
    view.setUint16(at + 8, 0, true); view.setUint16(at + 10, 0, true); view.setUint16(at + 12, 0x21, true);
    view.setUint32(at + 14, e.crc, true); view.setUint32(at + 18, e.data.length, true); view.setUint32(at + 22, e.data.length, true);
    view.setUint16(at + 26, e.name.length, true); view.setUint16(at + 28, 0, true);
    out.set(e.name, at + 30); out.set(e.data, at + 30 + e.name.length);
    at += 30 + e.name.length + e.data.length;
  }
  const directory = at;
  for (const e of entries) {
    view.setUint32(at, 0x02014b50, true); view.setUint16(at + 4, 20, true); view.setUint16(at + 6, 20, true);
    view.setUint16(at + 8, 0x0800, true); view.setUint16(at + 10, 0, true); view.setUint16(at + 12, 0, true); view.setUint16(at + 14, 0x21, true);
    view.setUint32(at + 16, e.crc, true); view.setUint32(at + 20, e.data.length, true); view.setUint32(at + 24, e.data.length, true);
    view.setUint16(at + 28, e.name.length, true);
    view.setUint32(at + 42, e.offset, true);
    out.set(e.name, at + 46);
    at += 46 + e.name.length;
  }
  view.setUint32(at, 0x06054b50, true); view.setUint16(at + 8, entries.length, true); view.setUint16(at + 10, entries.length, true);
  view.setUint32(at + 12, at - directory, true); view.setUint32(at + 16, directory, true);
  return out;
}

async function startEngine() {
  const config = window.ARRANGER_CONFIG || {};
  if (config.stdlibSources) {
    // This host cannot serve the zip that holds Python's standard library, so the library travels as
    // text and the zip is put together here. The engine asks for the zip by name; it is answered from memory.
    const sources = await (await fetch(config.stdlibSources)).json();
    const zip = zipFromTexts(sources);
    const realFetch = window.fetch.bind(window);
    window.fetch = (resource, options) =>
      String(resource && resource.url ? resource.url : resource).includes("python_stdlib.zip")
        ? Promise.resolve(new Response(zip, { status: 200, headers: { "Content-Type": "application/zip" } }))
        : realFetch(resource, options);
  }
  return loadPyodide({ indexURL: "vendor/pyodide/" });
}

async function boot() {
  try {
    status("Loading the music engine (a few seconds the first time)…", "busy");
    state.py = await startEngine();
    const code = await (await fetch("arranger.json")).json();
    state.py.FS.mkdirTree("/home/pyodide/arranger");
    for (const [path, text] of Object.entries(code)) state.py.FS.writeFile("/home/pyodide/" + path, text);
    state.web = state.py.pyimport("arranger.web");
    state.forms = JSON.parse(state.web.forms());
  } catch (e) {
    status("The music engine did not load here (" + (e.message || e) + "). The page cannot work without it.", "bad");
    return;
  }
  buildAddButtons();
  await loadStarters();
  await store.open();
  for (const id of ["open-original", "open-midi", "open-recipe", "open-edited", "starter"]) $(id).disabled = false;

  const saved = await store.get("session");
  try {
    if (saved && saved.bytes) {
      await openOriginal(new Uint8Array(saved.bytes), saved.filename, false);
      if (saved.midi) addMidi(new Uint8Array(saved.midi), false);
      state.meta = saved.meta || state.meta;
      state.moves = saved.moves || [];
      state.shelf.song = saved.song || null;
      state.scoreAsset = saved.asset || null;
      state.zip = saved.zip || null;
      drawZipVersions();
    } else {
      await openExample();
    }
  } catch (e) {
    await openExample();
  }
  await run();

  // If the page is hosted somewhere that offers its own save service, use it; otherwise the browser downloads directly.
  try { state.downloads = globalThis.claude ? await globalThis.claude.use("downloads") : null; } catch (e) { state.downloads = null; }
  setUpKeys();
  await setUpAsking();
  await setUpShelf();
  await setUpDesktop();
  if (hooks.song) hooks.song();
}

async function openExample() {
  const bytes = new Uint8Array(await (await fetch("example/ode-to-joy.xml")).arrayBuffer());
  await openOriginal(bytes, "ode-to-joy.musicxml", false);
  const text = await (await fetch("recipes/example-ode-to-joy.txt")).text();
  loadRecipeText(text);
}

async function loadStarters() {
  try {
    const list = await (await fetch("recipes/index.json")).json();
    for (const r of list) $("starter").append(el("option", { value: r.file, text: r.title }));
  } catch (e) { /* no starter recipes shipped */ }
}

// ---------------------------------------------------------------- the Mac app
//
// The page can be installed as an app from the Claude desktop app. Its window is refused a MIDI keyboard, like the
// frame on claude.ai (tried Dec 12, 2026), so the app is not offered for practising; the practice page is. Someone
// who installed it anyway still gets the app's own icon.

async function setUpDesktop() {
  try { state.desktop = globalThis.claude ? await globalThis.claude.use("desktop") : null; } catch (e) { state.desktop = null; }
  if (state.desktop && state.desktop.window) {
    // In the app's own window: give it an icon of its own.
    try { await state.desktop.app.dock.setIcon(appIcon()); } catch (e) { /* the stock icon, then */ }
  }
}

// The app's icon: three white keys and two black ones on the page's blue, drawn on a square.
function appIcon() {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d");
  g.fillStyle = "#2f5fd0";
  g.beginPath();
  g.roundRect(0, 0, 256, 256, 56);
  g.fill();
  const left = 48, top = 64, w = 160 / 3, h = 128;
  g.fillStyle = "#ffffff";
  for (let i = 0; i < 3; i++) g.fillRect(left + i * w + 3, top, w - 6, h);
  g.fillStyle = "#1d2433";
  for (const x of [left + w - 13, left + 2 * w - 13]) g.fillRect(x, top, 26, h * 0.6);
  return c.toDataURL("image/png");
}

// ---------------------------------------------------------------- a song from the shelf, as one zip
//
// The zip "Download this song" gives on the hosted page: the score, its MIDI file, and every version's recipe.
// Opened here in one go, so a song crosses to the practice page (which has no shelf) as one file. The working
// copy goes on the score; every version is listed under "Start from a recipe…", and stays listed until another
// score is opened.

async function openSongZip(bytes, filename) {
  status("Reading " + filename + "…", "busy");
  await tick();
  let song;
  const proxy = state.py.toPy(bytes);
  try {
    song = JSON.parse(state.web.song_zip(proxy));
  } catch (e) {
    status(lastLine(e), "bad");
    throw e;
  } finally {
    proxy.destroy();
  }
  const part = (name) => {
    const p = state.py.toPy(bytes);
    try { return bytesFrom(state.web.zip_part(p, name)); } finally { p.destroy(); }
  };
  const scoreName = song.score.split("/").pop();
  await openOriginal(part(song.score), scoreName);
  if (song.midi) addMidi(part(song.midi));
  state.zip = { name: filename.replace(/\.zip$/i, ""), versions: song.versions };
  loadRecipeText(song.versions[0].text);
  drawZipVersions();
  leaveShelfSong();                    // a song opened from a file is not the shelf's: its practice is kept here
  const brought = song.practice && hooks.practiceIn ? await hooks.practiceIn(JSON.parse(song.practice)) : "";
  const others = song.versions.length - 1;
  return `Opened ${scoreName}` + (song.midi ? " with its MIDI file" : "") + `. On the score: ${song.versions[0].name}.`
    + (others ? ` The other ${others === 1 ? "version is" : others + " versions are"} under "Start from a recipe…".` : "")
    + (brought ? " " + brought : "");
}

// "Download this song" where there is no shelf (the practice page): the score, its MIDI file, the versions it came
// with, the cards on the score now as the working copy, and the practice kept for it in this browser. Opened on
// another computer with "Open a score…", the practice is added to what is there.
async function songZipHere() {
  const stem = fileStem();
  const files = {};
  files[state.filename] = state.bytes;
  if (state.midi) files[state.filename.replace(/\.[^.]+$/, "") + ".mid"] = state.midi;
  const used = new Set();
  const add = (name, text) => {
    let n = name.replace(/[\\/:*?"<>|]+/g, " ").trim() || "Version";
    while (used.has(n)) n += " (2)";
    used.add(n);
    files[`Versions/${stem} - ${n} (recipe).toml`] = text;
  };
  add("Working copy", state.web.recipe_to_toml(JSON.stringify(state.moves), state.meta.title || "", state.meta.subtitle || "", state.meta.composer || ""));
  for (const v of (state.zip && state.zip.versions) || []) if (v.name !== "Working copy") add(v.name, v.text);
  if (hooks.practiceOut) files["Practice/practice.json"] = JSON.stringify(await hooks.practiceOut(), null, 1);
  return zipFromTexts(files);
}

async function downloadHere() {
  if (!state.info) return;
  try {
    await save(fileStem() + " (song and practice).zip", await songZipHere(), "application/zip");
  } catch (e) {
    status("Could not gather the song: " + lastLine(e), "bad");
  }
}

// The zip's versions, as a group of their own at the top of "Start from a recipe…".
function drawZipVersions() {
  const pick = $("starter");
  const old = $("zip-versions");
  if (old) old.remove();
  if (!state.zip || !state.zip.versions.length) return;
  const group = el("optgroup", { id: "zip-versions", label: "Versions in " + state.zip.name });
  state.zip.versions.forEach((v, i) => group.append(el("option", { value: "zip:" + i, text: v.name })));
  pick.insertBefore(group, pick.options[1] || null);
}

// ---------------------------------------------------------------- the Original

async function openOriginal(bytes, filename, remember = true) {
  state.scoreAsset = null;          // set again by whoever opened it from the shelf
  status("Reading " + filename + "…", "busy");
  await tick();
  let info;
  const proxy = state.py.toPy(bytes);
  try {
    info = JSON.parse(state.web.open_original(proxy, filename));
  } catch (e) {
    status("That file could not be read as a score. " + lastLine(e), "bad");
    throw e;
  } finally {
    proxy.destroy();
  }
  state.bytes = bytes;
  state.midi = null;
  state.filename = filename;
  state.zip = null;
  drawZipVersions();
  $("midi-note").textContent = 'MuseScore leaves a bar empty in MusicXML when it only says "repeat the bar before". The MIDI file of the same score restores those bars.';
  showInfo(info);
  state.meta = { title: info.title, subtitle: "", composer: info.composer };
  // A score that is only a piano part on two staves is already for two hands: put the upper staff
  // in the right hand and the lower in the left straight away, so it can be seen, played and practised.
  state.moves = info.piano && remember ? [{ move: "as_written", upper: info.piano.upper, lower: info.piano.lower }] : [];
  state.past = [];
  state.future = [];
  if (remember) remember_();
}

function showInfo(info) {
  state.info = info;
  $("song").textContent = `${info.title}: ${info.bars} bars, ${info.lines.length} lines` + (info.chords ? `, ${info.chords} chord symbols` : "");
  const list = $("lines");
  list.replaceChildren();
  for (const line of info.lines) {
    list.append(el("li", {}, el("span", { text: line.name }), el("span", { class: "meta", text: `${line.notes} notes  ${line.low}–${line.high}` })));
  }
  $("song-download").hidden = !!state.shelf.db;
  if (hooks.info) hooks.info(info);
}

function addMidi(bytes, remember = true) {
  const proxy = state.py.toPy(bytes);
  let out;
  try {
    out = JSON.parse(state.web.add_midi(proxy));
  } finally {
    proxy.destroy();
  }
  state.midi = bytes;
  showInfo(out.info);
  $("midi-note").textContent = out.filled.length ? "Filled from the MIDI file. " + out.filled.join(" ") : "The MIDI file was read. No bars were missing.";
  if (remember) remember_();
}

function lastLine(e) {
  const text = String(e && e.message ? e.message : e).trim().split("\n");
  return text[text.length - 1].replace(/^\w+(Error|Exception): /, "");
}

function remember_() {
  store.set("session", { bytes: state.bytes, midi: state.midi, filename: state.filename, meta: state.meta, moves: state.moves, song: state.shelf.song, zip: state.zip, asset: state.scoreAsset || null });
  shelfSaveSoon();
}

// ---------------------------------------------------------------- the recipe

function setMoves(moves, keepHistory = true) {
  state.pending = null;   // any other change to the recipe settles a suggestion that was showing
  drawPending();
  if (keepHistory) {
    state.past.push(JSON.stringify(state.moves));
    state.future = [];
  }
  state.moves = moves;
  remember_();
  return run();
}

function loadRecipeText(text) {
  const recipe = JSON.parse(state.web.recipe_from_toml(text));
  state.meta = {
    title: recipe.title || state.info.title,
    subtitle: recipe.subtitle || "",
    composer: recipe.composer || state.info.composer,
  };
  state.past.push(JSON.stringify(state.moves));
  state.future = [];
  state.moves = recipe.moves;
  state.wantsMidi = recipe.needs_midi && !state.midi;
  remember_();
}

async function run() {
  if (!state.info) return;
  stopPlayback();
  status("Working…", "busy");
  await tick();
  let out;
  try {
    out = JSON.parse(state.web.run(JSON.stringify(state.moves), state.meta.title, state.meta.subtitle, state.meta.composer, state.fingerings));
  } catch (e) {
    status("Something went wrong: " + lastLine(e), "bad");
    return;
  }
  // The recipe's own result is kept for the recipe panel and for saving; the score shown may be the lead sheet instead.
  state.arranged = { empty: out.empty };
  const want = hooks.lead ? hooks.lead() : null;
  let leadSays = "";
  if (want) {
    try {
      const sheet = JSON.parse(state.web.view(JSON.stringify(want), want.subtitle, state.fingerings));
      out = { ...out, ...sheet, lead: want };
      leadSays = sheet.says;
    } catch (e) {
      leadSays = lastLine(e).replace(/^ValueError: /, "") + " The full score is shown.";
    }
  }
  if (hooks.leadSaid) hooks.leadSaid(leadSays);
  state.result = out;
  if (!out.empty && shownHand() !== "both") { try { out.musicxml = sheetText(false); } catch (e) { /* both hands, then */ } }
  drawMoves();
  drawReach();
  offerSections();
  if (typeof PlayIn !== "undefined") PlayIn.fill();
  await drawScore();
  const n = out.labels.length;
  status(out.error ? `Stopped at move ${out.error.index + 1}. The score shows the ${n} before it.` : n ? `${n} move${n === 1 ? "" : "s"} applied.` : "Ready.", out.error ? "bad" : "");
  if (state.wantsMidi && !state.midi) status("This recipe expects the song's MIDI file as well: add it from the Song menu (Add its MIDI file…), or some bars will be empty.", "bad");
  for (const id of ["undo", "redo", "clear", "play", "save-zip"]) $(id).disabled = false;
  $("undo").disabled = !state.past.length;
  $("redo").disabled = !state.future.length;
  $("clear").disabled = !state.moves.length;
  $("play").disabled = out.empty;
  $("listen").disabled = out.empty;
  $("eighths-wrap").hidden = out.empty || !out.bars.some((b) => b[2] === 1.5);
  $("save-zip").disabled = state.arranged.empty;
  $("from-bar").max = out.bars.length;
  $("to-bar").max = out.bars.length;
  refreshStyles();
  if (hooks.drawn) hooks.drawn();
  if (hooks.ran) hooks.ran();
}

function describe(move) {
  // A one-line reminder of a move's settings, in the form's own words.
  const form = state.forms.forms[move.move];
  if (!form) return "";
  const parts = [];
  for (const f of form.fields) {
    const v = move[f.name];
    if (v === undefined || v === "" || (Array.isArray(v) && !v.length)) continue;
    if (f.type === "line") parts.push(String(v));
    else if (f.type === "lines") parts.push([].concat(v).length > 3 ? `${[].concat(v).length} lines` : [].concat(v).join(", "));
    else if (f.type === "voice") parts.push(state.forms.voices[v] || v);
    else if (f.type === "bars") parts.push(`${f.label.toLowerCase()}: ${v.join(", ")}`);
    else if (f.type === "choice" && f.default !== undefined && v !== f.default) {
      const opt = f.options.find((o) => o[0] === v);
      parts.push(`${f.label.toLowerCase()}: ${opt ? opt[1] : v}`);
    } else if (f.type === "number" && v !== f.default) parts.push(`${f.label.toLowerCase()}: ${v}`);
    else if (f.type === "long") parts.push(`${[].concat(v).length} lines`);
    else if (f.type === "words") parts.push("in " + [].concat(v).join(", "));
    else if (f.type === "text" && move.move === "by_hand") parts.push(String(v));
    else if (move.move === "played_line" && f.name === "line") parts.push(String(v));
    else if (move.move === "played_line" && f.name === "notes") parts.push(`${String(v).split(/\s+/).filter(Boolean).length} notes`);
  }
  return parts.join(" · ");
}

function drawMoves() {
  const list = $("moves");
  list.replaceChildren();
  const out = state.result;
  state.moves.forEach((move, i) => {
    const form = state.forms.forms[move.move];
    const failed = out.error && out.error.index === i;
    const skipped = out.error && i > out.error.index;
    const did = failed ? out.error.message.replace(/^move \d+ \([^)]*\): /, "") : skipped ? "Not applied: an earlier move stopped." : out.labels[i] || "";
    // One card: its name and what it did, with its settings and its actions behind the ⋯ button.
    const settings = describe(move);
    list.append(
      el("li", { class: "move" + (failed ? " failed" : skipped ? " skipped" : "") },
        el("div", { class: "head" },
          el("span", { class: "name", text: form ? form.title : move.move }),
          el("details", { class: "card-menu" },
            el("summary", { class: "btn small quiet", "aria-label": "Change, move or remove this card", title: "Change, move or remove this card", text: "⋯" }),
            el("div", { class: "card-acts" },
              el("button", { class: "btn small", type: "button", text: "Change", onclick: () => openForm(move.move, i) }),
              el("button", { class: "btn small quiet", type: "button", text: "↑ Earlier", disabled: i === 0, onclick: () => swap(i, i - 1) }),
              el("button", { class: "btn small quiet", type: "button", text: "↓ Later", disabled: i === state.moves.length - 1, onclick: () => swap(i, i + 1) }),
              el("button", { class: "btn small quiet", type: "button", text: "Remove", onclick: () => setMoves(state.moves.filter((_, j) => j !== i)) })))),
        el("div", { class: "did short", text: did, title: did }),
        el("div", { class: "did settings", text: settings })));
  });
  $("no-moves").hidden = state.moves.length > 0;
}

// ---------------------------------------------------------------- the page's guess at the sections

function guessSections() {
  // Worked out once for each song opened (it looks at the Original only); whether a card names them is checked each time.
  const file = state.filename || (state.info && state.info.title) || "";
  if (!state.guess || state.guess.file !== file) {
    try { state.guess = { file, ...JSON.parse(state.web.guess_sections("[]")) }; }
    catch (e) { state.guess = { file, named: true, marks: [], parts: [], said: "" }; }
  }
  return state.guess;
}

function sectionsAt() {
  // After the lines played in, before every other card: the guess counts the Original's bars.
  let at = 0;
  while (at < state.moves.length && state.moves[at].move === "played_line") at++;
  return at;
}

function offerSections() {
  const box = $("form-offer");
  if (!box) return;
  const g = state.info ? guessSections() : null;
  const named = !g || g.named || (state.info.sections || []).length || state.moves.some((m) => m.move === "sections");
  if (named || !g.parts.length || state.notNow[g.file]) { box.hidden = true; return; }
  box.replaceChildren(
    el("p", {}, el("b", { text: "This song doesn't name its parts. " }), document.createTextNode("The page's guess: " + g.said + ".")),
    el("div", { class: "row" },
      el("button", { class: "btn small", type: "button", text: "Check and add", onclick: () => openForm("sections", null) }),
      el("button", { class: "btn small quiet", type: "button", text: "Not now", onclick: () => { state.notNow[g.file] = true; box.hidden = true; } })));
  box.hidden = false;
}

function swap(i, j) {
  const moves = state.moves.slice();
  [moves[i], moves[j]] = [moves[j], moves[i]];
  setMoves(moves);
}

function drawReach() {
  const r = state.result.reach;
  const words = (s) => (s === 0 ? "single notes" : s <= 12 ? "within an octave" : `up to ${s} semitones`);
  $("reach").textContent = state.result.empty ? "" : `Reach: right hand ${words(r.right.widest)}, left hand ${words(r.left.widest)}`;
}

function buildAddButtons() {
  const row = $("add-buttons");
  for (const name of state.forms.order) {
    const form = state.forms.forms[name];
    row.append(el("button", { class: "btn small", type: "button", text: form.title, title: form.says, onclick: () => openForm(name, null) }));
  }
}

// ---------------------------------------------------------------- the form for one move

function openForm(name, index) {
  const form = state.forms.forms[name];
  const guess = name === "sections" && index === null ? guessSections() : null;
  const current = index === null ? (guess && guess.marks.length ? { marks: guess.marks } : {}) : state.moves[index];
  state.editing = { name, index };
  $("dialog-title").textContent = form.title;
  $("dialog-says").textContent = form.says;
  if (guess && guess.marks.length) {
    // The page's guess fills the card; the reasons are shown so a wrong guess is easy to spot and fix.
    $("dialog-says").textContent = "This is the page's guess. Check it against the music, change any name or bar, then Add.";
    $("dialog-says").append(el("ul", { class: "guess-why" }, ...guess.parts.map((p) =>
      el("li", {}, el("b", { text: `${p.name}, bars ${p.first}–${p.last}: ` }), document.createTextNode(p.why.join("; ") + ".")))));
  }
  $("dialog-ok").textContent = index === null ? "Add" : "Apply";
  const holder = $("dialog-fields");
  holder.replaceChildren();
  const main = el("div", { class: "field-group", style: "display:flex;flex-direction:column;gap:12px" });
  const more = el("div", {});
  form.fields.forEach((f, k) => {
    const id = "f-" + f.name;
    const value = current[f.name] !== undefined ? current[f.name] : f.default;
    let input;
    if (f.type === "line" || f.type === "lines") {
      input = el("select", { id, multiple: f.type === "lines" });
      const chosen = [].concat(value === undefined ? [] : value);
      // The lines in the file, and any played in (they come first in the recipe).
      const fromFile = new Map(state.info.lines.map((l) => [l.name, l]));
      const every = [...state.info.lines, ...((state.result && state.result.lines) || []).filter((l) => !fromFile.has(l.name))];
      for (const line of every) {
        const o = el("option", { value: line.name, text: line.low ? `${line.name}  (${line.notes} notes, ${line.low}–${line.high})` : `${line.name}  (${line.notes} notes, played in)` });
        o.selected = chosen.includes(line.name);
        input.append(o);
      }
    } else if (f.type === "voice") {
      input = el("select", { id });
      for (const [v, words] of Object.entries(state.forms.voices)) {
        const o = el("option", { value: v, text: words });
        o.selected = v === value;
        input.append(o);
      }
    } else if (f.type === "choice") {
      input = el("select", { id });
      f.options.forEach(([v, words], n) => {
        const o = el("option", { value: String(n), text: words });
        o.selected = v === value;
        input.append(o);
      });
    } else if (f.type === "number") {
      input = el("input", { id, type: "number", step: "0.5", value: value ?? 0 });
    } else if (f.type === "words") {
      input = el("input", { id, type: "text", placeholder: f.hint || "" });
      input.value = [].concat(value ?? []).join(", ");
    } else if (f.type === "long") {
      input = el("textarea", { id, rows: "12", wrap: "off", placeholder: f.hint || "" });
      input.value = [].concat(value ?? []).join("\n");
    } else {
      input = el("input", { id, type: "text", value: Array.isArray(value) ? value.join(", ") : value ?? "", placeholder: f.hint || "" });
    }
    const hint = f.type === "lines" ? "Hold Ctrl or ⌘ to choose several." : f.type === "bars" ? "Bar numbers, with commas. Leave empty for none." : "";
    const field = el("label", { class: "field", for: id }, el("span", { text: f.label }), input, hint ? el("span", { class: "hint", text: hint }) : null);
    // The first few settings are the ones usually needed; the rest sit under "More settings".
    const changed = current[f.name] !== undefined && current[f.name] !== f.default;
    (k < 4 || changed ? main : more).append(field);
  });
  holder.append(main);
  if (more.children.length) holder.append(el("details", { class: "more" }, el("summary", { text: "More settings" }), more));
  $("move-dialog").showModal();
}

function barsFrom(text) {
  // Bar numbers as typed: "6, 7, 10" or a stretch such as "6-13", or both.
  const out = [];
  for (const part of text.split(/[ ,;]+/)) {
    const m = part.match(/^(\d+)\s*[-–]\s*(\d+)$/);
    if (m) { for (let n = Number(m[1]); n <= Number(m[2]) && out.length < 2000; n++) out.push(n); }
    else if (/^\d+$/.test(part) && Number(part) > 0) out.push(Number(part));
  }
  return out;
}

function readForm() {
  const { name } = state.editing;
  const form = state.forms.forms[name];
  const move = { move: name };
  for (const f of form.fields) {
    const input = $("f-" + f.name);
    let v;
    if (f.type === "line") v = input.value;
    else if (f.type === "lines") v = Array.from(input.selectedOptions).map((o) => o.value);
    else if (f.type === "voice") v = input.value;
    else if (f.type === "choice") v = f.options[Number(input.value)][0];
    else if (f.type === "number") v = Number(input.value);
    else if (f.type === "bars") v = barsFrom(input.value);
    else if (f.type === "long") v = input.value.split("\n").map((l) => l.trim()).filter(Boolean);
    else if (f.type === "words") v = input.value.split(",").map((w) => w.trim()).filter(Boolean);
    else v = input.value;
    const isEmpty = v === "" || (Array.isArray(v) && !v.length);
    if (!isEmpty) move[f.name] = v;  // every setting is written down, so a recipe means the same thing wherever it is run
  }
  return move;
}

// ---------------------------------------------------------------- the score

async function drawScore() {
  const out = state.result;
  const note = $("sheet-note");
  if (out.empty) {
    $("sheet").replaceChildren();
    state.osmd = null;
    note.hidden = false;
    note.textContent = "The score is empty. Assign a line to a hand to begin: usually the melody to the right hand.";
    return;
  }
  note.hidden = true;
  await tick();
  try {
    $("sheet").replaceChildren();
    state.osmd = new opensheetmusicdisplay.OpenSheetMusicDisplay($("sheet"), {
      autoResize: true, backend: "svg", drawTitle: true, drawSubtitle: true, drawComposer: true,
      drawPartNames: false, drawMeasureNumbers: true, followCursor: true,
      // Every bar is drawn, empty ones too: a run of empty bars folded into one long rest would put the marks,
      // the loop band and the bar you click on the wrong bars (a lead sheet or solo loop often starts with rests).
      autoGenerateMultipleRestMeasuresFromRestMeasures: false,
    });
    await state.osmd.load(out.musicxml);
    state.osmd.zoom = Number($("zoom").value) / 100;
    state.osmd.render();
    markBars();
    nameNotes();
  } catch (e) {
    note.hidden = false;
    note.textContent = "The score could not be drawn: " + (e.message || e) + " The files can still be saved.";
    state.osmd = null;
  }
}

// ---------------------------------------------------------------- playback

const player = { ctx: null, timer: null, live: [], secondsPerQuarter: 0.5, out: null, run: null, resume: null, bar: 0 };

function stopPlayback() {
  if (player.timer) clearInterval(player.timer);
  player.timer = null;
  const was = player.run;
  player.run = null;
  if (was && hooks.stopped) hooks.stopped(was);
  for (const g of player.live) { try { g.gain.cancelScheduledValues(0); g.gain.setTargetAtTime(0, player.ctx.currentTime, 0.02); } catch (e) { /* already ended */ } }
  player.live = [];
  $("play").textContent = player.resume ? "Resume" : "Play";
  $("listen").textContent = "Listen";
  $("pause").hidden = true;
  $("count").textContent = player.resume ? `paused at bar ${player.resume.bar}` : "";
  $("start-over").hidden = !player.resume;
  try { if (state.osmd && state.osmd.cursor) state.osmd.cursor.hide(); } catch (e) { /* no cursor */ }
}

// Everything goes out through one volume control and a limiter, so it can be loud without crackling.
function output() {
  const ctx = player.ctx;
  if (!player.out || player.out.context !== ctx) {
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -10; limiter.knee.value = 8; limiter.ratio.value = 8; limiter.attack.value = 0.003; limiter.release.value = 0.2;
    player.out = ctx.createGain();
    player.out.gain.value = 2.2;
    player.out.connect(limiter).connect(ctx.destination);
  }
  return player.out;
}

function strike(pitch, when, seconds, loud) {
  const ctx = player.ctx;
  const freq = 440 * Math.pow(2, (pitch - 69) / 12);
  const gain = ctx.createGain();
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = Math.min(6000, Math.max(freq * 6, 1400));
  const ring = Math.max(0.12, Math.min(seconds, 4));
  gain.gain.setValueAtTime(0, when);
  gain.gain.linearRampToValueAtTime(loud, when + 0.006);
  gain.gain.exponentialRampToValueAtTime(loud * 0.35, when + Math.min(0.25, ring));
  gain.gain.exponentialRampToValueAtTime(0.0005, when + ring + 0.15);
  // A low note is mostly below what small loudspeakers can give, so the lower the note, the more of its
  // overtones are added: that is what lets a laptop or a phone carry a bass line.
  const low = Math.min(1, Math.max(0, (260 - freq) / 180));
  const partials = [["triangle", 1, 1], ["sine", 2, 0.25 + 0.55 * low], ["sine", 3, 0.08 + 0.4 * low], ["sine", 4, 0.28 * low], ["sine", 5, 0.16 * low]];
  for (const [type, mult, level] of partials) {
    if (level <= 0) continue;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq * mult;
    g.gain.value = level;
    osc.connect(g).connect(gain);
    osc.start(when);
    osc.stop(when + ring + 0.2);
  }
  gain.connect(filter).connect(output());
  player.live.push(gain);
  if (player.live.length > 400) player.live.splice(0, 200);
}

// The click: a short tick, higher on the first beat of a bar.
// `soft`: an eighth inside a beat of 6/8, 9/8 or 12/8, lower and quieter, so the beats still stand out.
function clickAt(when, first, soft = false) {
  const ctx = player.ctx;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "square";
  osc.frequency.value = first ? 1760 : soft ? 880 : 1175;
  gain.gain.setValueAtTime(0, when);
  gain.gain.linearRampToValueAtTime(first ? 0.16 : soft ? 0.045 : 0.1, when + 0.002);
  gain.gain.exponentialRampToValueAtTime(0.0005, when + 0.05);
  osc.connect(gain).connect(output());
  osc.start(when);
  osc.stop(when + 0.07);
  player.live.push(gain);
}

// Which bars to play: "from" and "to" as typed, put in order and kept inside the piece.
function practiceRange(out) {
  const last = out.bars.length;
  const from = Math.min(Math.max(1, Number($("from-bar").value) || 1), last);
  const typed = Number($("to-bar").value);
  const to = typed ? Math.min(Math.max(from, typed), last) : last;
  return { from, to, whole: !typed };
}

// The eighths between the beats, where a beat is a dotted quarter (6/8, 9/8, 12/8) and Eighths is ticked:
// the second and third eighth of the beat, in quarter notes after it. Elsewhere none.
function eighthsIn(beatLength) {
  return beatLength === 1.5 && $("click-eighths").checked ? [0.5, 1] : [];
}

// Every beat in a stretch of bars: [when in quarter notes, is it the first of its bar, bar number, beat number].
function beatsIn(out, from, to) {
  const beats = [];
  for (let b = from; b <= to; b++) {
    const [start, length, beat] = out.bars[b - 1];
    for (let k = 0; start + k * beat < start + length - 1e-9; k++) beats.push([start + k * beat, k === 0, b, k + 1]);
  }
  return beats;
}

// Play the bars chosen. { listen: true }: the page plays both hands and nothing played on the keyboard is marked.
// After Pause, Play resumes from the bar it stopped in; Loop then goes round from the first bar chosen.
function play(how = {}) {
  const out = state.result;
  if (!out || out.empty) return;
  if (player.timer) { player.resume = null; stopPlayback(); return; }
  const listen = !!how.listen;
  if (hooks.beforePlay) hooks.beforePlay();
  try {
    player.ctx = player.ctx || new (window.AudioContext || window.webkitAudioContext)();
    player.ctx.resume();
  } catch (e) {
    status("This browser would not start the sound.", "bad");
    return;
  }
  const speed = Number($("speed").value) / 100;
  const spq = player.secondsPerQuarter = 60 / (out.tempo * speed);
  const range = practiceRange(out);
  const { to, whole } = range;
  const resumed = player.resume && player.resume.bar > range.from && player.resume.bar <= to ? player.resume.bar : 0;
  player.resume = null;
  $("start-over").hidden = true;
  const from = resumed || range.from;
  const loop = $("loop").checked;
  const hear = listen ? "both" : $("hear").value;
  const click = $("click").checked || hear === "none";
  const startQ = out.bars[from - 1][0];
  const loopQ = out.bars[range.from - 1][0];       // where a time round starts after the first
  const loopNote = Math.max(0, out.notes.findIndex((n) => n[0] >= loopQ));
  const loopBeats = resumed ? beatsIn(out, range.from, to) : null;
  // Playing to the end of the piece, let the last notes ring; stopping at a bar, stop at its bar line.
  const endQ = whole && !loop ? out.length + 1 : out.bars[to - 1][0] + out.bars[to - 1][1];
  const beats = beatsIn(out, from, to);
  const firstNote = Math.max(0, out.notes.findIndex((n) => n[0] >= startQ));
  const heard = (voice) => hear === "both" || (hear !== "none" && voice.startsWith(hear));
  const count = $("count");

  // One bar of clicks first, if asked for: as many beats as the first bar has.
  let lead = 0.15;
  const countIn = [];
  if ($("count-in").checked) {
    const [, length, beat] = out.bars[from - 1];
    const n = Math.max(1, Math.round(length / beat));
    for (let k = 0; k < n; k++) {
      countIn.push([player.ctx.currentTime + lead + k * beat * spq, k + 1]);
      clickAt(countIn[k][0], k === 0);
      for (const e of eighthsIn(beat)) clickAt(countIn[k][0] + e * spq, false, true);
    }
    lead += n * beat * spq;
  }

  // Each time round is a "pass": when it starts, and how far its notes and clicks have been handed to the sound engine.
  // Sing and play: the tune played quietly as a guide, if asked for. It is not listened for.
  const guide = out.guide && $("view").value === "sing" && $("sing-guide").checked ? out.guide : null;
  const guideAt = (q) => (guide ? Math.max(0, guide.findIndex((n) => n[0] >= q - 1e-6)) : 0);
  const passes = [{ at: player.ctx.currentTime + lead, note: firstNote, beat: 0, q0: startQ, from, beats, g: guideAt(startQ) }];
  let showing = null;
  let cursor = null;
  try { cursor = state.osmd && state.osmd.cursor; if (cursor) { cursor.reset(); cursor.show(); } } catch (e) { cursor = null; }
  $("play").textContent = "Stop";
  if (listen) $("listen").textContent = "Stop";
  $("pause").hidden = false;
  // What is being played, for the listening code: the bars, the speed, and when this time round began.
  const run = player.run = { startQ, endQ, spq, from, to, whole, loop, hear, listen, speed: Math.round(speed * 100), at: passes[0].at, finished: false };

  const timer = player.timer = setInterval(() => {
    const now = player.ctx.currentTime;
    const ahead = now + 0.35;
    // Hand the sound engine everything that starts in the next third of a second, into the next time round if need be.
    for (let guard = 0; guard < 8; guard++) {
      const pass = passes[passes.length - 1];
      const horizon = pass.q0 + (ahead - pass.at) / spq;
      while (pass.note < out.notes.length && out.notes[pass.note][0] < Math.min(horizon, endQ)) {
        const [start, dur, pitch, staccato, voice] = out.notes[pass.note++];
        if (!heard(voice)) continue;
        const when = pass.at + (start - pass.q0) * spq;
        const ends = loop || !whole ? Math.min(start + dur, endQ) : start + dur;       // nothing rings over the end of the stretch
        // The tune a little to the fore when both hands play; a hand on its own at full strength.
        const loud = hear !== "both" ? 0.22 : voice === "right.1" ? 0.22 : 0.18;
        strike(pitch, Math.max(when, now), (ends - start) * spq * (staccato ? 0.5 : 1), loud);
      }
      while (guide && pass.g < guide.length && guide[pass.g][0] < Math.min(horizon, endQ)) {
        const [start, dur, pitch] = guide[pass.g++];
        if (start < pass.q0 - 1e-6) continue;
        const when = pass.at + (start - pass.q0) * spq;
        strike(pitch, Math.max(when, now), (Math.min(start + dur, endQ) - start) * spq, 0.09);
      }
      while (click && pass.beat < pass.beats.length && pass.beats[pass.beat][0] < horizon) {
        const [q, first, bar] = pass.beats[pass.beat++];
        const at = pass.at + (q - pass.q0) * spq;
        clickAt(Math.max(at, now), first);
        for (const e of eighthsIn(out.bars[bar - 1][2])) clickAt(Math.max(at + e * spq, now), false, true);
      }
      if (loop && horizon >= endQ) passes.push({ at: pass.at + (endQ - pass.q0) * spq, note: loopNote, beat: 0, q0: loopQ, from: range.from, beats: loopBeats || beats, g: guideAt(loopQ) });
      else break;
    }
    // Where the music is now: the latest time round that has begun.
    while (passes.length > 1 && passes[1].at <= now) {
      const ended = passes.shift();
      showing = null;
      if (hooks.roundEnded) hooks.roundEnded(run, ended.at, false);
      if (player.timer !== timer) return;   // the listening code stopped or restarted the music
      run.at = passes[0].at;
      run.startQ = passes[0].q0;            // after a resume, the next time round starts at the first bar chosen
      run.from = passes[0].from;
    }
    const pass = passes[0];
    const quarter = pass.q0 + (now - pass.at) / spq;
    if (quarter < pass.q0) {
      const left = countIn.filter(([t]) => t <= now).length;
      count.textContent = left ? `count in: ${left}` : "";
    } else {
      const bs = pass.beats;
      let i = bs.length - 1;
      while (i > 0 && bs[i][0] > quarter + 1e-6) i--;
      if (quarter < endQ && bs.length) { player.bar = bs[i][2]; count.replaceChildren((listen ? "listening: " : "") + `bar ${bs[i][2]}  ·  beat `, el("span", { class: "beat" }, String(bs[i][3]))); }
      // Walk the cursor up to where the music is; from the top again on each time round.
      try {
        if (cursor) {
          if (showing !== pass) { cursor.reset(); showing = pass; }
          let steps = 0;
          while (!cursor.iterator.EndReached && cursor.iterator.currentTimeStamp.RealValue * 4 < quarter - 0.01 && steps++ < 4000) cursor.next();
        }
      } catch (e) { cursor = null; }
    }
    if (hooks.tick) hooks.tick(quarter);
    if (!loop && quarter > endQ + (whole ? 0 : 0.05)) {
      if (hooks.roundEnded) hooks.roundEnded(run, pass.at, true);
      if (player.timer === timer) stopPlayback();
    }
  }, 40);
}

// ---------------------------------------------------------------- saving

async function save(filename, data, type) {
  if (state.downloads) {
    try {
      await state.downloads.save({ filename, data });
      status("Saved " + filename + ".");
    } catch (e) {
      status(e && e.code === "declined" ? "Not saved." : "Could not save: " + ((e && e.message) || e), e && e.code === "declined" ? "" : "bad");
    }
    return;
  }
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = el("a", { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  status("Saved " + filename + ".");
}

function fileStem() {
  return (state.meta.title || state.info.title || "arrangement").replace(/[\\/:*?"<>|]+/g, " ").trim();
}

function bytesFrom(proxy) {
  const bytes = proxy.toJs();
  proxy.destroy();
  return bytes;
}

// ---------------------------------------------------------------- wiring

$("open-original").addEventListener("click", () => $("file-original").click());
$("file-original").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (/\.zip$/i.test(file.name)) {
      const said = await openSongZip(bytes, file.name);
      leaveShelfSong();
      await run();
      status(said);
      return;
    }
    await openOriginal(bytes, file.name);
    leaveShelfSong();
    await run();
  } catch (err) { /* the status line already says why */ }
});

$("open-midi").addEventListener("click", () => $("file-midi").click());
$("file-midi").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file || !state.info) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    addMidi(bytes);
    await run();
    await shelfAddMidi(bytes, file.name);
  } catch (err) { status("That MIDI file could not be used. " + lastLine(err), "bad"); }
});

// A score changed by hand in MuseScore comes back as one last move holding the differences.
$("open-edited").addEventListener("click", () => $("file-edited").click());
$("file-edited").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file || !state.info) return;
  try {
    const edited = new Uint8Array(await file.arrayBuffer());
    const out = JSON.parse(state.web.adopt(JSON.stringify(state.moves), edited, file.name));
    setMoves(out.moves);
    await run();
    await shelfAddEdition(edited, file.name);
    const said = [out.bars.length ? `Your score is in: ${out.bars.length} bars differ from the first one.` : "Your score is in: the same notes as before."];
    if (out.fingered.length) said.push(`Your own finger numbers are kept in ${out.fingered.length} bars.`);
    if (out.kept.length) said.push(`${out.kept.length} of your fixes made again on top of it.`);
    if (out.done.length) said.push(`${out.done.length} fixes dropped because your score already has them.`);
    if (out.overridden.length) said.push(`${out.overridden.length} fixes left out because you changed those bars yourself.`);
    status(said.join(" "));
  } catch (err) { status("That score could not be brought in. " + lastLine(err), "bad"); }
});

$("open-recipe").addEventListener("click", () => $("file-recipe").click());
$("file-recipe").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    loadRecipeText(await file.text());
    await run();
  } catch (err) { status("That file is not an Arranger recipe. " + lastLine(err), "bad"); }
});

$("starter").addEventListener("change", async (e) => {
  const file = e.target.value;
  e.target.value = "";
  if (!file) return;
  try {
    if (file.startsWith("zip:")) {
      const v = state.zip.versions[Number(file.slice(4))];
      loadRecipeText(v.text);
      await run();
      status(`On the score: ${v.name}.`);
      return;
    }
    loadRecipeText(await (await fetch("recipes/" + file)).text());
    await run();
  } catch (err) { status("That recipe could not be loaded. " + lastLine(err), "bad"); }
});

$("undo").addEventListener("click", () => {
  if (!state.past.length) return;
  state.future.push(JSON.stringify(state.moves));
  setMoves(JSON.parse(state.past.pop()), false);
});
$("redo").addEventListener("click", () => {
  if (!state.future.length) return;
  state.past.push(JSON.stringify(state.moves));
  setMoves(JSON.parse(state.future.pop()), false);
});
$("clear").addEventListener("click", () => setMoves([]));

$("dialog-cancel").addEventListener("click", () => $("move-dialog").close());
$("move-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const move = readForm();
  const { index } = state.editing;
  $("move-dialog").close();
  const moves = state.moves.slice();
  // "seen" is the corrections card's note to itself (the finger numbers in the file last brought in); it has no field, so carry it over.
  if (index !== null && moves[index].seen && move.move === "by_hand") move.seen = moves[index].seen;
  if (index === null && move.move === "sections" && state.guess && !state.guess.named) moves.splice(sectionsAt(), 0, move);
  else if (index === null) moves.push(move); else moves[index] = move;
  setMoves(moves);
});

$("play").addEventListener("click", () => play());
$("listen").addEventListener("click", () => {
  if (player.timer) { const was = player.run && player.run.listen; player.resume = null; stopPlayback(); if (was) return; }
  play({ listen: true });
});
// Pause: stop where the music is; Play (or Space) goes on from the start of that bar.
$("pause").addEventListener("click", pause);
function pause() {
  if (!player.timer || !player.run) return;
  const bar = player.bar || player.run.from;
  const listened = player.run.listen;
  player.resume = { bar, listen: listened };
  stopPlayback();
  if (listened) { $("play").textContent = "Play"; $("listen").textContent = "Resume"; }
}
$("start-over").addEventListener("click", () => { player.resume = null; stopPlayback(); });
// Choosing other bars forgets where it paused.
for (const id of ["from-bar", "to-bar"]) $(id).addEventListener("change", () => { if (player.resume && !player.timer) { player.resume = null; stopPlayback(); } });
$("speed").addEventListener("input", () => { $("speed-out").textContent = $("speed").value + "%"; });
$("speed").addEventListener("change", () => { if (player.timer) { stopPlayback(); play(); } });
// Changing what is practised while it plays starts it again with the new choice.
for (const id of ["from-bar", "to-bar", "loop", "hear", "click"]) {
  $(id).addEventListener("change", () => { if (player.timer) { stopPlayback(); play(); } });
}
// The panel on the left can be put away to give the score the whole width. Remembered on this computer.
function showSide(show) {
  document.body.classList.toggle("wide", !show);
  const b = $("side-toggle");
  b.textContent = show ? "◀ Hide the panel" : "▶ Show the panel";
  b.title = show ? "Hide the panel on the left to give the score the whole width." : "Bring back the panel with the Original and the recipe.";
  b.setAttribute("aria-expanded", String(show));
  try { localStorage.setItem("arranger.side", show ? "1" : "0"); } catch (e) { /* no storage here */ }
  // Draw the score again at its new width.
  try { if (state.osmd && state.result && !state.result.empty) { state.osmd.render(); markBars(); nameNotes(); } } catch (e) { /* drawn again on the next change */ }
}
$("side-toggle").addEventListener("click", () => { stopPlayback(); showSide(document.body.classList.contains("wide")); });

// The rows above the score can be folded away too, leaving Play and where the music is. Remembered here.
function showControls(show) {
  document.body.classList.toggle("compact", !show);
  const b = $("controls-toggle");
  b.textContent = show ? "▲ Hide the controls" : "▼ Show the controls";
  b.setAttribute("aria-expanded", String(show));
  try { localStorage.setItem("arranger.controls", show ? "1" : "0"); } catch (e) { /* no storage here */ }
}
$("controls-toggle").addEventListener("click", () => showControls(document.body.classList.contains("compact")));
try { if (localStorage.getItem("arranger.controls") === "0") showControls(false); } catch (e) { /* no storage here */ }
// Where the music is, shown in the folded row as well.
new MutationObserver(() => { $("count-mini").textContent = $("count").textContent; }).observe($("count"), { childList: true, subtree: true, characterData: true });

// Space plays and stops, from anywhere but a place to type, so the hands can stay at the keyboard.
document.addEventListener("keydown", (e) => {
  if (e.key !== " " || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
  if ($("move-dialog").open || $("play").disabled) return;
  e.preventDefault();
  if (player.timer) pause();                     // Space pauses; Space again goes on from that bar
  else if (player.resume && player.resume.listen) play({ listen: true });
  else play();
});
try { if (localStorage.getItem("arranger.side") === "0") showSide(false); } catch (e) { /* no storage here */ }

// ---------------------------------------------------------------- the practice view of the score

// Which hand the score shows: both, unless one hand is chosen to play and "show only that hand" is ticked.
function shownHand() {
  const hear = $("hear").value;
  return $("show-one").checked && (hear === "right" || hear === "left") ? hear : "both";
}

// The score as it should look now: finger numbers or not, both hands or one. Saving always saves the whole score.
function sheetText(whole) {
  const lead = state.result && state.result.lead;
  return state.web.sheet(lead ? lead.subtitle : state.meta.subtitle, state.fingerings, whole ? "both" : shownHand());
}

async function redrawSheet() {
  if (!state.result || state.result.empty) return;
  stopPlayback();
  try {
    state.result.musicxml = sheetText(false);
    await drawScore();
  } catch (e) {
    status("The score could not be drawn again: " + (e.message || e), "bad");
  }
}

// Where each bar sits on the drawn page, in pixels from the corner of the drawing: [left, top, width, height].
function barBoxes() {
  const boxes = [];
  try {
    const px = 10 * state.osmd.zoom;
    for (const staves of state.osmd.GraphicSheet.MeasureList) {
      const top = staves[0].PositionAndShape, bottom = staves[staves.length - 1].PositionAndShape;
      boxes.push([top.AbsolutePosition.x * px, (top.AbsolutePosition.y - 1) * px, top.BorderRight * px,
                  (bottom.AbsolutePosition.y + 5 - (top.AbsolutePosition.y - 1)) * px]);
    }
  } catch (e) { return []; }
  return boxes;
}

// Tint the bars chosen for practice. Nothing is tinted when the whole piece plays from bar 1.
function markBars() {
  if (hooks.marks) hooks.marks();
  const sheet = $("sheet");
  for (const old of sheet.querySelectorAll(".bar-marks")) old.remove();
  const out = state.result;
  const svg = sheet.querySelector("svg");
  if (!out || out.empty || !state.osmd || !svg) return;
  const { from, to, whole } = practiceRange(out);
  if (whole && from === 1) return;
  const boxes = barBoxes();
  const layer = el("div", { class: "bar-marks" });
  const at = svg.getBoundingClientRect(), base = sheet.getBoundingClientRect();
  layer.style.left = (at.left - base.left) + "px";
  layer.style.top = (at.top - base.top) + "px";
  for (let b = from; b <= (whole ? from : to) && b <= boxes.length; b++) {
    const [x, y, w, h] = boxes[b - 1];
    const mark = el("div", { class: (b === from ? "first " : "") + (b === (whole ? from : to) ? "last" : "") });
    Object.assign(mark.style, { left: x + "px", top: y + "px", width: w + "px", height: h + "px" });
    layer.append(mark);
  }
  sheet.append(layer);
}

// Click a bar to start there; hold Shift and click to end there.
$("sheet").addEventListener("click", (e) => {
  const svg = $("sheet").querySelector("svg");
  if (!svg || !state.osmd || !state.result || state.result.empty) return;
  const at = svg.getBoundingClientRect();
  const x = e.clientX - at.left, y = e.clientY - at.top;
  const hit = barBoxes().findIndex(([bx, by, bw, bh]) => x >= bx && x < bx + bw && y >= by && y < by + bh);
  if (hit < 0) return;
  const bar = hit + 1;
  if (e.shiftKey) {
    const from = Number($("from-bar").value) || 1;
    if (bar < from) { $("to-bar").value = from; $("from-bar").value = bar; } else $("to-bar").value = bar;
  } else {
    $("from-bar").value = bar;
    if (Number($("to-bar").value) && Number($("to-bar").value) < bar) $("to-bar").value = "";
  }
  $("from-bar").dispatchEvent(new Event("change"));
});

// The practice settings are remembered on this computer (not the bars: those belong to one song).
const PRACTICE = ["loop", "hear", "click", "count-in", "show-one", "speed"];
function rememberPractice() {
  try {
    localStorage.setItem("arranger.practice", JSON.stringify(Object.fromEntries(PRACTICE.map((id) => [id, $(id).type === "checkbox" ? $(id).checked : $(id).value]))));
  } catch (e) { /* no storage here */ }
}
try {
  const kept = JSON.parse(localStorage.getItem("arranger.practice") || "{}");
  for (const id of PRACTICE) if (id in kept) { if ($(id).type === "checkbox") $(id).checked = !!kept[id]; else $(id).value = kept[id]; }
  $("speed-out").textContent = $("speed").value + "%";
} catch (e) { /* no storage here */ }
for (const id of PRACTICE) $(id).addEventListener("change", rememberPractice);
for (const id of ["from-bar", "to-bar", "loop"]) $(id).addEventListener("change", markBars);
$("show-one").addEventListener("change", redrawSheet);
$("hear").addEventListener("change", () => { if ($("show-one").checked) redrawSheet(); });
let resizeTimer = null;
window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(markBars, 500); });

// Finger numbers: a way of looking at the score, not a move. The choice is remembered on this computer.
try { state.fingerings = localStorage.getItem("arranger.fingerings") === "1"; } catch (e) { /* no storage here */ }
$("fingerings").checked = state.fingerings;
$("fingerings").addEventListener("change", async () => {
  state.fingerings = $("fingerings").checked;
  try { localStorage.setItem("arranger.fingerings", state.fingerings ? "1" : "0"); } catch (e) { /* no storage here */ }
  await redrawSheet();
});

// Note names: a letter on every note head, drawn over the score so it can be switched on and off without
// changing a note. White on a filled head, black on an open one. Sharps and flats as the score spells them.
const NOTE_LETTER = { 0: "C", 2: "D", 4: "E", 5: "F", 7: "G", 9: "A", 11: "B" };

function nameNotes() {
  const svg = $("sheet").querySelector("svg");
  if (!svg) return;
  for (const old of svg.querySelectorAll(".note-names")) old.remove();
  if (!state.noteNames || !state.osmd || !state.result || state.result.empty) return;
  const ns = "http://www.w3.org/2000/svg";
  const layer = document.createElementNS(ns, "g");
  layer.setAttribute("class", "note-names");
  layer.setAttribute("pointer-events", "none");
  // The drawing is scaled to fit, so a place on the screen is turned back into a place in the drawing.
  const back = svg.getScreenCTM().inverse(), scale = back.a;
  const items = [];
  try {
    for (const staves of state.osmd.GraphicSheet.MeasureList) for (const staff of staves) for (const entry of staff.staffEntries) {
      for (const voice of entry.graphicalVoiceEntries) {
        const notes = voice.notes.filter((gn) => gn.sourceNote && gn.sourceNote.Pitch && !gn.sourceNote.isRest());
        if (!notes.length) continue;
        const group = notes[0].getSVGGElement && notes[0].getSVGGElement();
        if (!group) continue;
        // A chord's heads come out of the drawing in no fixed order, so pair them with the notes bottom to top.
        const heads = [...group.querySelectorAll(".vf-notehead")].map((h) => ({ h, r: h.getBoundingClientRect() })).sort((p, q) => q.r.top - p.r.top);
        if (heads.length !== notes.length) continue;
        notes.sort((p, q) => p.sourceNote.Pitch.getHalfTone() - q.sourceNote.Pitch.getHalfTone());
        notes.forEach((gn, i) => {
          const pitch = gn.sourceNote.Pitch, r = heads[i].r;
          const letter = NOTE_LETTER[pitch.FundamentalNote];
          if (!letter || !r.width) return;
          const at = new DOMPoint(r.left + r.width / 2, r.top + r.height / 2).matrixTransform(back);
          items.push({
            entry, x: at.x, y: at.y, letter,
            open: gn.sourceNote.Length && gn.sourceNote.Length.RealValue >= 0.5,
            least: Math.min(r.width, r.height) * scale * 0.5,     // never smaller than the real head
          });
        });
      }
    }
  } catch (e) { return; }
  // Every note gets the same size of head, so the page reads evenly: a little larger than the real head
  // (the median real head over the whole score), crowded chords overlapping slightly.
  const sizes = items.map((a) => a.least).sort((p, q) => p - q);
  const r = (sizes[Math.floor(sizes.length / 2)] || 0) * 1.25;
  for (const a of items) a.r = r;
  const discs = document.createElementNS(ns, "g"), letters = document.createElementNS(ns, "g");
  for (const a of items) {
    // A larger head over the real one, with the letter inside: black with a white letter where the note is
    // filled, white with a thick black rim and a black letter where it is open.
    const rim = a.open ? a.r * 0.1 : 0;
    const disc = document.createElementNS(ns, "ellipse");
    disc.setAttribute("cx", a.x);
    disc.setAttribute("cy", a.y);
    disc.setAttribute("rx", a.r - rim);
    disc.setAttribute("ry", a.r - rim);
    disc.setAttribute("fill", a.open ? "#fff" : "#000");
    disc.setAttribute("stroke", "#000");
    disc.setAttribute("stroke-width", a.open ? a.r * 0.2 : 0);
    discs.append(disc);
    const t = document.createElementNS(ns, "text");
    t.textContent = a.letter;   // a sharp or flat is already drawn beside the head by the score
    t.setAttribute("x", a.x);
    t.setAttribute("y", a.y);
    t.setAttribute("text-anchor", "middle");
    t.setAttribute("dy", "0.36em");
    t.setAttribute("font-size", a.r * 2 * 0.95);
    t.setAttribute("font-weight", "700");
    t.setAttribute("font-family", "Arial, Helvetica, sans-serif");
    t.setAttribute("fill", a.open ? "#000" : "#fff");
    letters.append(t);
  }
  layer.append(discs, letters);
  svg.append(layer);
}

try { state.noteNames = localStorage.getItem("arranger.noteNames") === "1"; } catch (e) { /* no storage here */ }
$("note-names").checked = state.noteNames;
$("note-names").addEventListener("change", () => {
  state.noteNames = $("note-names").checked;
  try { localStorage.setItem("arranger.noteNames", state.noteNames ? "1" : "0"); } catch (e) { /* no storage here */ }
  nameNotes();
});

// The keyboard over the solo loop grows with the score: 96 points high at the usual size, up to 200.
function sizeKeys() {
  const z = Number($("zoom").value) / 85;
  document.documentElement.style.setProperty("--keys-h", Math.round(Math.min(200, Math.max(80, 96 * z))) + "px");
  document.documentElement.style.setProperty("--keys-font", Math.round(Math.min(20, Math.max(12, 13 * z))) + "px");
}

function setSize(value) {
  const z = $("zoom");
  z.value = Math.max(Number(z.min), Math.min(Number(z.max), Math.round(value / 5) * 5));
  $("size-out").textContent = z.value + "%";
  sizeKeys();
  try { localStorage.setItem("arranger.size", z.value); } catch (e) { /* no storage here */ }
  if (!state.osmd) return;
  state.osmd.zoom = Number(z.value) / 100;
  state.osmd.render();
  markBars();
  nameNotes();
}
$("zoom").addEventListener("change", () => setSize(Number($("zoom").value)));
$("zoom").addEventListener("input", () => { $("size-out").textContent = $("zoom").value + "%"; });
$("more-toggle").addEventListener("click", () => {
  const open = $("more-controls").classList.toggle("open");
  $("more-toggle").setAttribute("aria-expanded", String(open));
  $("more-toggle").textContent = open ? "Less ▴" : "More ▾";
});
$("size-down").addEventListener("click", () => setSize(Number($("zoom").value) - 15));
$("size-up").addEventListener("click", () => setSize(Number($("zoom").value) + 15));
try { const kept = Number(localStorage.getItem("arranger.size")); if (kept) { $("zoom").value = kept; } } catch (e) { /* no storage here */ }
$("size-out").textContent = $("zoom").value + "%";
sizeKeys();

$("save-zip").addEventListener("click", () => {
  const stem = fileStem();
  const data = bytesFrom(state.web.bundle(JSON.stringify(state.moves), stem, state.meta.title, state.meta.subtitle, state.meta.composer, state.fingerings));
  save(stem + ".zip", data, "application/zip");
});
$("save-xml").addEventListener("click", () => save(fileStem() + ".musicxml", sheetText(true), "application/vnd.recordare.musicxml+xml"));
$("save-mid").addEventListener("click", () => save(fileStem() + ".mid", bytesFrom(state.web.midi()), "audio/midi"));
$("save-recipe").addEventListener("click", () =>
  save(fileStem() + " (recipe).toml", state.web.recipe_to_toml(JSON.stringify(state.moves), state.meta.title, state.meta.subtitle, state.meta.composer), "text/plain"));

// ---------------------------------------------------------------- asking for a change in words
//
// Claude is asked through the hosting page. It answers with changes to the recipe's cards, which are
// checked and replayed by the same code as a card made by hand. It never writes into the score.

async function setUpAsking() {
  try { state.sample = globalThis.claude ? await globalThis.claude.use("sample") : null; } catch (e) { state.sample = null; }
  // The practice page: Claude with the API key pasted on this computer (Song menu, On this computer).
  if (!state.sample && !!!globalThis.claude && keyGet("claude")) state.sample = claudeSampler(keyGet("claude"));
  $("ask-section").hidden = !state.sample;
  $("ask-elsewhere").hidden = !!state.sample;     // the practice page: say where asking is
  $("ask-words").disabled = !state.sample;
  $("ask-go").disabled = !state.sample;
}

function drawTalk() {
  const box = $("talk");
  box.replaceChildren();
  for (const turn of state.talk) {
    box.append(el("div", { class: "you", text: turn.you }));
    if (turn.claude) box.append(el("div", { class: "claude", text: turn.claude }));
    if (turn.note) box.append(el("div", { class: "note" + (turn.bad ? " bad" : ""), text: turn.note }));
  }
  box.scrollTop = box.scrollHeight;
}

function drawPending() {
  $("pending").hidden = !state.pending;
}

function askTools(moves) {
  // What Claude may look at and try while it works. Each answer is small, and nothing here changes the recipe.
  const safely = (f) => (input) => {
    try { return f(input || {}); } catch (e) { throw new Error(lastLine(e)); }
  };
  const bars = { first: { type: "integer", description: "First bar, counting from 1" }, last: { type: "integer", description: "Last bar; leave out for one bar" } };
  return [
    ...($("view").value === "sing" ? [{ name: "look_at_sing_and_play",
      description: "What the Accompaniment plays in some bars: the notes Tim sees and plays there now (its comping, the Instrumental's bars it uses, and its own cards), in the key chosen. Use this, not look_at_bars, for requests about the Accompaniment.",
      inputSchema: { type: "object", properties: { first: { type: "integer" }, last: { type: "integer" } }, required: ["first"] },
      execute: safely((i) => state.web.ask_look_sing(Number(i.first), Number(i.last ?? i.first))) }] : []),
    { name: "look_at_bars",
      description: "Show what the two hands play now in some bars (at most 8 at a time), voice by voice, with the chord symbols there.",
      inputSchema: { type: "object", properties: bars, required: ["first"] },
      execute: safely((i) => state.web.ask_look(moves, Number(i.first), Number(i.last ?? i.first))) },
    { name: "look_at_line",
      description: "Show what one line of the song plays in some bars (at most 8 at a time): a line of the Original, or one Tim played in.",
      inputSchema: { type: "object", properties: { line: { type: "string", description: "The line's name, exactly as listed" }, ...bars }, required: ["line", "first"] },
      execute: safely((i) => state.web.ask_line(String(i.line), Number(i.first), Number(i.last ?? i.first), moves)) },
    { name: "try_changes",
      description: "Try a list of changes on the recipe without keeping them. Says whether the recipe still works and which bars of each hand came out different.",
      inputSchema: { type: "object", properties: { changes: { type: "array", items: { type: "object" } } }, required: ["changes"] },
      execute: safely((i) => {
        const tried = JSON.parse(state.web.ask_try(moves, JSON.stringify(i.changes || [])));
        delete tried.moves;
        return JSON.stringify(tried);
      }) },
    ...(typeof Talk !== "undefined" ? [{ name: "set_up_practice",
      description: "Set up the page for playing, practising or improvising, at once: what to show, which bars, loop, speed, hands, click and so on. Give only what Tim asked for. It does not change the arrangement.",
      inputSchema: { type: "object", properties: {
        mode: { type: "string", enum: ["practice", "improvise", "arrange"] },
        show: { type: "string", enum: ["full", "sing", "solo", "scale"], description: "full: the Instrumental (the piano plays everything); sing: the Accompaniment (Tim sings, the piano plays chords and bass); solo: the solo loop (improvising); scale: the scale" },
        first_bar: { type: "integer" }, last_bar: { type: "integer", description: "leave out to play to the end" },
        section: { type: "string", description: "a section name from the brief, instead of bars" },
        loop: { type: "boolean" }, speed: { type: "integer", description: "percent, 25 to 110" },
        click: { type: "boolean" }, count_in: { type: "boolean" },
        page_plays: { type: "string", enum: ["both", "right", "left", "none"] },
        tim_plays: { type: "string", enum: ["both", "right", "left"] },
        solo_step: { type: "integer", description: "1 to 11" },
        left_hand: { type: "string", enum: ["roots", "root_fifth", "root_fifth_octave", "shells", "rootless", "broken", "octaves"], description: "roots is the simplest: one bass note held for each chord" },
        sing_right_hand: { type: "string", enum: ["held", "beats", "offbeats", "broken"], description: "sing and play: held is a chord held at each chord name (simplest)" },
        sing_key: { type: "integer", description: "sing and play: half steps up or down, -6 to 6" },
        sing_my_arrangement: { type: "boolean", description: "sing and play: play Tim's own arrangement where nobody sings (intro, breaks, ending)" },
        sing_my_bars: { type: "string", description: "sing and play: more bars to play from Tim's own arrangement, like \"1-4, 36-39\"; an empty string clears them" },
        sing_guide: { type: "boolean", description: "sing and play: play the tune quietly as a guide" },
        sing_songbook: { type: "boolean", description: "sing and play: chord names and words only" },
        sing_hold_pushes: { type: "boolean", description: "sing and play: a chord that comes in on the last eighth before a bar line is held over the bar line (tied), not struck again on beat 1" },
        start: { type: "string", enum: ["play", "listen", "wait"], description: "start once you have answered: play along, the page plays it for Tim to hear, or wait for Tim's notes" },
      } },
      execute: safely((i) => Talk.setUp(i)) }] : []),
  ];
}

function whatChanged(tried) {
  const hand = (name, h) => h.how_many ? `${name} hand: bar${h.how_many === 1 ? "" : "s"} ${h.bars_changed}.` : `${name} hand: no change.`;
  const parts = [hand("Right", tried.right), hand("Left", tried.left)];
  const sung = tried.sing_and_play;
  if (sung && !sung.error) {
    // With the Accompaniment showing, say which of the two versions changed.
    parts[0] = "Instrumental: " + parts[0];
    parts.unshift(sung.bars_changed === "none" ? "Accompaniment: no change." : `Accompaniment: bar${sung.bars_changed.includes(",") ? "s" : ""} ${sung.bars_changed}.`);
  } else parts[0] = "Instrumental: " + parts[0];
  if (tried.chords_changed) parts.push("Chord symbols changed.");
  if (tried.sections_changed) parts.push("Section names changed.");
  return parts.join(" ");
}

async function ask() {
  if (state.asking) { state.asking.abort(); return; }   // the button reads "Stop" while Claude is working
  const words = $("ask-words").value.trim();
  if (!words || !state.info || !state.sample) return;
  const before = state.moves;
  const moves = JSON.stringify(before);
  const earlier = state.talk.slice(-4);
  const turn = { you: words, claude: "", note: "Thinking…", bad: false };
  state.talk.push(turn);
  drawTalk();
  $("ask-words").value = "";
  $("ask-go").textContent = "Stop";
  state.asking = new AbortController();
  try {
    let prompt = state.web.ask_brief(moves, $("view").value);
    if (earlier.length) {
      prompt += "\n\n# Earlier in this conversation (the recipe above already has whatever Tim kept)\n" +
        earlier.map((t) => `Tim: ${t.you}\nYou: ${t.claude}${t.note ? "\n(" + t.note + ")" : ""}`).join("\n");
    }
    prompt += "\n\n# Tim's request\n" + words;
    const got = await state.sample(prompt, {
      tools: askTools(moves),
      cache: false,
      signal: state.asking.signal,
      onText: () => { if (turn.note === "Thinking…") { turn.note = "Writing the answer…"; drawTalk(); } },
    });
    const answer = JSON.parse(state.web.ask_read(got.text || ""));
    turn.claude = answer.say || "";
    turn.note = "";
    if (answer.changes.length) {
      const tried = JSON.parse(state.web.ask_try(moves, JSON.stringify(answer.changes)));
      if (state.moves !== before) {
        turn.note = "The recipe changed while Claude was working, so its suggestion was not used. Ask again.";
        turn.bad = true;
      } else if (!tried.ok) {
        turn.note = "Not done: what Claude tried did not pass the check, so nothing was changed. (" + tried.why + ")";
        turn.bad = true;
      } else if (tried.nothing_changed) {
        turn.note = "Not done: this would change nothing in the score.";
      } else {
        await setMoves(tried.moves);
        state.pending = { before };
        drawPending();
        turn.note = whatChanged(tried) + " Play it, then keep it or put it back.";
      }
    } else if (!turn.claude) {
      turn.note = "Claude gave no answer. Try saying it another way.";
      turn.bad = true;
    }
  } catch (e) {
    turn.bad = true;
    if (state.asking.signal.aborted) { turn.note = "Stopped."; turn.bad = false; }
    else if (e && e.code === "not_granted") turn.note = "Claude was not allowed to answer here. Asking stays off until the page is opened again.";
    else if (e && e.code === "rate_limited") turn.note = "Claude is busy just now. Wait a minute and ask again.";
    else if (e && (e.code === "bad_key" || e.code === "no_credit" || e.code === "offline")) turn.note = e.message;
    else turn.note = "Claude could not answer: " + ((e && e.message) || e);
    if (e && e.code === "not_granted") { $("ask-words").disabled = true; $("ask-go").disabled = true; }
  }
  state.asking = null;
  $("ask-go").textContent = "Ask";
  drawTalk();
  return turn;
}

$("ask-go").addEventListener("click", ask);
$("ask-words").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !state.asking) { e.preventDefault(); ask(); }
});
$("ask-keep").addEventListener("click", () => {
  state.pending = null;
  drawPending();
  const last = state.talk[state.talk.length - 1];
  if (last) { last.note = last.note.replace(" Play it, then keep it or put it back.", " Kept."); drawTalk(); }
});
$("ask-back").addEventListener("click", async () => {
  if (!state.pending) return;
  const before = state.pending.before;
  await setMoves(before);
  const last = state.talk[state.talk.length - 1];
  if (last) { last.note = "Put back: the recipe is as it was before."; last.bad = false; drawTalk(); }
});

// ---------------------------------------------------------------- the song shelf
//
// Each song's files and its versions kept with the page, private to its owner, there from any computer.
// The band score, MIDI and edited MuseScore files are kept as they were loaded. A song's working copy
// saves itself as cards change; a version kept by name is never written over.

const SHELF = "shelf";

function toBase64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

function fromBase64(text) {
  const raw = atob(text.trim());
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function shelfUpload(bytes, name) {
  const added = new Date().toISOString();
  if (state.shelf.files) return { asset: await state.shelf.files.put(bytes), name, size: bytes.length, added };   // GitHub
  // On claude.ai files are kept as text: the store takes text but not music files as they are.
  const got = await state.shelf.assets.upload(new Blob([toBase64(bytes)], { type: "text/plain" }));
  return { asset: got.id, name, size: bytes.length, added };
}

async function versionMoves(v) {
  // A version holds its cards, or (when it was put there from outside the page, being large) the place they
  // are kept, perhaps with a few more cards after them.
  let moves = v.moves || [];
  if (!v.moves && v.moves_file && state.shelf.files) {
    moves = JSON.parse(new TextDecoder().decode(await state.shelf.files.get(v.moves_file)));
  } else if (!v.moves && v.moves_file) {
    const answer = await fetch("/_blob/" + v.moves_file);
    if (!answer.ok) throw new Error("the cards of " + (v.name || "a version") + " could not be fetched from the shelf");
    moves = JSON.parse(await answer.text());
  }
  return moves.concat(v.more_moves || []);
}

async function shelfFetch(file) {
  if (state.shelf.files) return state.shelf.files.get(file.asset);   // GitHub
  const answer = await fetch("/_blob/" + file.asset);
  if (!answer.ok) throw new Error("the file " + file.name + " could not be fetched from the shelf");
  return fromBase64(await answer.text());
}

function shelfWrite(work) {
  // One write at a time, in order; a failure is said once and does not stop the next.
  state.shelf.writing = state.shelf.writing.then(work).catch((e) => {
    const full = e && e.code === "quota_exceeded";
    status(full ? "The shelf is full: remove some versions, then try again." : "Could not save to the shelf: " + ((e && e.message) || e), "bad");
  });
  return state.shelf.writing;
}

function slugFor(title) {
  const base = (title || "song").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "song";
  return base + "-" + Math.random().toString(36).slice(2, 7);
}

function whenText(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  return d.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

async function setUpShelf() {
  try {
    state.shelf.db = globalThis.claude ? await globalThis.claude.use("db") : null;
    state.shelf.assets = globalThis.claude ? await globalThis.claude.use("assets") : null;
  } catch (e) { state.shelf.db = state.shelf.assets = null; }
  if (!state.shelf.db || !state.shelf.assets) {
    state.shelf.db = state.shelf.assets = null;
    // The practice page: the shelf in Tim's private GitHub repo, with the key pasted on this computer.
    const repo = (window.ARRANGER_CONFIG || {}).songsRepo;
    if (!!globalThis.claude || !repo || !keyGet("github")) return;   // no shelf here: everything else works as before
    const gh = githubStore(repo, keyGet("github"));
    state.shelf.db = gh;
    state.shelf.files = gh.files;
    state.shelf.github = gh;
  }
  $("shelf-section").hidden = false;
  $("song-download").hidden = true;                      // the shelf has its own
  $("stays-here").textContent = state.shelf.github
    ? "Files saved here go to your computer's downloads. Your songs above are kept in GitHub and follow you to any computer."
    : "Files saved here go to your computer's downloads. The song shelf above keeps songs with the page.";
  const late = setTimeout(() => { $("shelf-now").textContent = "The shelf cannot be reached yet."; }, 10000);
  state.shelf.db.collection(SHELF).orderBy("updated", "desc").onSnapshot((snap) => {
    clearTimeout(late);
    state.shelf.songs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    drawShelf();
    if (!state.shelf.relinkTried) { state.shelf.relinkTried = true; relink(); }
    if (state.shelf.song) newestScore();          // the list may arrive after the song was reopened from this browser
  }, (e) => {
    clearTimeout(late);
    $("shelf-now").textContent = "The shelf cannot be reached: " + ((e && e.message) || e);
  });
  if (state.shelf.song) {
    state.shelf.listed = state.shelf.song;
    state.shelf.version = "draft";
    await loadVersions(state.shelf.song);
    await newestWorkingCopy();
    await adoptLocalPractice(state.shelf.song);
  }
  drawShelf();
  if (state.shelf.github) {
    // Back from another computer: look again for songs and changes made there.
    document.addEventListener("visibilitychange", async () => {
      if (document.visibilityState !== "visible" || !state.shelf.db) return;
      try {
        const snap = await state.shelf.db.collection(SHELF).orderBy("updated", "desc").get();
        state.shelf.songs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        if (state.shelf.song) { await loadVersions(state.shelf.song); await newestWorkingCopy(); }
        drawShelf();
      } catch (e) { /* said on the next save */ }
    });
    // A save still on its way to GitHub is lost if the tab closes: the browser asks first.
    window.addEventListener("beforeunload", (e) => { if (state.shelf.github && state.shelf.github.busy()) { e.preventDefault(); e.returnValue = ""; } });
  }
}

// The page remembers which shelf song is open, so a reload opens it as the shelf's (its practice kept there).
function rememberLink() {
  store.set("session", { bytes: state.bytes, midi: state.midi, filename: state.filename, meta: state.meta, moves: state.moves, song: state.shelf.song, zip: state.zip, asset: state.scoreAsset || null });
}

// A song open as a plain file (from a zip, or after a reload that lost the link: Dec 12) that is on the shelf
// (same file name and size) is linked to it again, quietly.
async function relink() {
  if (state.shelf.song || !state.bytes || !state.filename) return;
  const match = state.shelf.songs.find((x) => x.score && x.score.name === state.filename && x.score.size === state.bytes.length);
  if (!match) return;
  state.shelf.song = match.id;
  state.shelf.listed = match.id;
  state.shelf.version = "draft";
  rememberLink();
  await loadVersions(match.id);
  await newestWorkingCopy();
  const n = await adoptLocalPractice(match.id);
  drawShelf();
  if (n) status("This song is on your shelf: the practice kept in this browser has gone there too.");
}

// Practice kept in this browser for the open file (before it was on the shelf, or while the link was lost) is
// added to the shelf song's practice, then taken out of this browser. Says how many records went.
async function adoptLocalPractice(songId) {
  if (!state.shelf.db || !songId || typeof emptyProgress !== "function") return 0;
  const prefix = "practice:here:" + (state.filename || "") + "/";
  let n = 0;
  for (const key of await store.keys(prefix)) {
    const local = await store.get(key);
    if (!local) { await store.del(key); continue; }
    const ref = state.shelf.db.doc(`${SHELF}/${songId}/practice/${key.slice(prefix.length)}`);
    let kept = null;
    try { kept = (await ref.get()).data() || null; } catch (e) { continue; }   // try again next time
    const tidy = (d) => { const x = { ...emptyProgress(), ...(d || {}) }; for (const k of ["cleanDays", "spots", "passes"]) if (!Array.isArray(x[k])) x[k] = []; return x; };
    const merged = Listen.mergeProgress(tidy(kept), tidy(local));
    if (local.label && !merged.label) merged.label = local.label;
    try { await ref.set(merged); } catch (e) { continue; }   // not saved: kept here, tried again next time
    await store.del(key);
    n++;
  }
  if (n && typeof coach === "object") { coach.key = null; if (typeof songCheck === "function") songCheck(); }
  return n;
}

// The song open in this browser may have been changed on another computer since. Its working copy on the shelf
// is the newest, so the cards are taken from there.
// The song's score may have been changed on the shelf (a new file with words, say). The page keeps the score it
// opened in this browser, so it is fetched again when the shelf's is a different file. The cards stay.
async function newestScore() {
  if (state.shelf.fetchingScore) return false;
  state.shelf.fetchingScore = true;
  try { return await newestScoreNow(); } finally { state.shelf.fetchingScore = false; }
}

async function newestScoreNow() {
  const song = currentSong();
  if (!song || !song.score || !state.info) return false;
  const want = song.score.asset;
  if (state.scoreAsset === want) return false;
  if (!state.scoreAsset && state.bytes && state.bytes.length === song.score.size && state.filename === song.score.name) {
    state.scoreAsset = want;            // the same file, opened before the page kept track of which
    return false;
  }
  const songId = state.shelf.song, moves = state.moves, meta = state.meta;
  try {
    const bytes = await shelfFetch(song.score);
    // The link to the shelf stays: the cards are the same, so a save while this happens changes nothing.
    await openOriginal(bytes, song.score.name, false);
    state.scoreAsset = want;
    state.moves = moves;
    state.meta = meta;
    state.shelf.song = songId;
    await run();
    await store.set("session", { bytes: state.bytes, midi: state.midi, filename: state.filename, meta: state.meta, moves: state.moves, song: songId, zip: state.zip, asset: want });
    status("Brought in the newest score of this song from your shelf.");
    return true;
  } catch (e) {
    state.shelf.song = songId;
    return false;
  }
}

async function newestWorkingCopy() {
  await newestScore();
  const draft = state.shelf.versions.find((v) => v.id === "draft");
  if (!draft || !state.info) return;
  try {
    const moves = await versionMoves(draft);
    if (JSON.stringify(moves) === JSON.stringify(state.moves)) return;
    const songId = state.shelf.song;
    state.shelf.song = null;              // not saved back while it is put in
    state.moves = moves;
    state.meta = draft.meta || state.meta;
    state.past = [];
    state.future = [];
    await run();
    state.shelf.song = songId;
    state.shelf.version = "draft";
    state.shelf.saved = draft.updated || draft.created;
    rememberLink();
    status("Brought in the newest working copy of this song from your shelf.");
  } catch (e) { /* keep what is here */ }
}

function currentSong() {
  return state.shelf.songs.find((s) => s.id === state.shelf.song) || null;
}

async function loadVersions(songId) {
  try {
    const snap = await state.shelf.db.collection(`${SHELF}/${songId}/versions`).orderBy("created", "desc").get();
    state.shelf.versions = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (e) { state.shelf.versions = []; }
}

function drawShelf() {
  const pick = $("shelf-songs");
  const chosen = pick.value || state.shelf.song || "";
  pick.replaceChildren(el("option", { value: "", text: state.shelf.songs.length ? "Choose a song…" : "No songs on the shelf yet" }));
  for (const s of [...state.shelf.songs].sort((p, q) => (p.title || "").localeCompare(q.title || "", undefined, { sensitivity: "base" }))) pick.append(el("option", { value: s.id, text: s.title }));   // alphabetical
  pick.value = state.shelf.songs.some((s) => s.id === chosen) ? chosen : "";

  const list = $("shelf-versions");
  list.replaceChildren();
  const shown = pick.value;
  if (shown && shown === state.shelf.listed) {
    const song = state.shelf.songs.find((s) => s.id === shown);
    const files = [song.score && "band score", song.midi && "MIDI", (song.editions || []).length && `${song.editions.length} MuseScore file${song.editions.length === 1 ? "" : "s"} of yours`].filter(Boolean);
    list.append(el("li", { class: "meta", text: "Kept: " + files.join(", ") + "." }));
    for (const v of state.shelf.versions) {
      const open = state.shelf.song === shown && state.shelf.version === v.id;
      const remove = el("button", { class: "btn small", type: "button", text: "Remove", title: "Remove this version from the shelf" });
      remove.addEventListener("click", () => removeVersion(shown, v, remove));
      // The name and its date stack on the left; the buttons sit together on the right, so every row lines up.
      const row = el("li", { class: open ? "open" : "" },
        el("div", { class: "what" },
          el("span", { class: "vname", text: (v.kind === "draft" ? "Working copy" : v.name) + (open ? " (open)" : "") }),
          el("span", { class: "meta", text: (v.kind === "draft" ? "saves itself, " : "") + whenText(v.updated || v.created) })),
        el("div", { class: "acts" },
          el("button", { class: "btn small", type: "button", text: "Open", onclick: () => openFromShelf(shown, v.id) }),
          v.kind === "draft" ? null : remove));
      list.append(row);
    }
  }
  const song = currentSong();
  $("shelf-now").textContent = song
    ? `Open now: ${song.title}, ${state.shelf.version === "draft" || !state.shelf.version ? "working copy" : "a kept version, now your working copy"}.` + (state.shelf.saved ? ` Saved ${whenText(state.shelf.saved)}.` : "")
    : state.info ? "The song open now is not on the shelf." : "";
  $("shelf-put").hidden = !!song || !state.bytes;
  $("shelf-keep").hidden = !song;
  $("shelf-download").hidden = !shown;
  if (hooks.song) hooks.song();
}

$("shelf-songs").addEventListener("change", async () => {
  const id = $("shelf-songs").value;
  state.shelf.listed = id;
  if (id) await loadVersions(id);
  drawShelf();
});

function leaveShelfSong() {
  state.shelf.song = null;
  state.shelf.version = null;
  state.shelf.saved = null;
  remember_();
  if (state.shelf.db) drawShelf();
}

async function openFromShelf(songId, versionId) {
  const song = state.shelf.songs.find((s) => s.id === songId);
  if (!song) return;
  try {
    status("Fetching " + song.title + " from the shelf…", "busy");
    const version = (await state.shelf.db.doc(`${SHELF}/${songId}/versions/${versionId}`).get()).data();
    if (!version) throw new Error("that version is no longer on the shelf");
    if (versionId !== "draft") {
      // The working copy is about to become this version. If it holds changes kept nowhere else, keep them first.
      await loadVersions(songId);
      const draft = state.shelf.versions.find((v) => v.id === "draft");
      const draftMoves = draft ? await versionMoves(draft) : [];
      let keptElsewhere = false;
      for (const v of state.shelf.versions) {
        if (v.id !== "draft" && JSON.stringify(await versionMoves(v)) === JSON.stringify(draftMoves)) { keptElsewhere = true; break; }
      }
      if (draft && draftMoves.length && !keptElsewhere) {
        const now = new Date().toISOString();
        const { id: _unused, ...body } = draft;
        await shelfWrite(() => state.shelf.db.collection(`${SHELF}/${songId}/versions`).add({ ...body, moves: draftMoves, kind: "kept", name: "Working copy, " + new Date(draft.updated || now).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }), created: now, updated: now }));
      }
    }
    const score = await shelfFetch(song.score);
    const midi = song.midi ? await shelfFetch(song.midi) : null;
    state.shelf.song = null;   // nothing is saved while the song is being opened
    await openOriginal(score, song.score.name, false);
    state.scoreAsset = song.score.asset;
    if (midi) addMidi(midi, false);
    state.meta = version.meta || state.meta;
    state.moves = await versionMoves(version);
    state.past = [];
    state.future = [];
    state.shelf.song = songId;
    state.shelf.version = versionId;
    state.shelf.saved = version.updated || version.created;
    await adoptLocalPractice(songId);
    store.set("session", { bytes: state.bytes, midi: state.midi, filename: state.filename, meta: state.meta, moves: state.moves, song: songId, asset: state.scoreAsset || null });
    await run();
    // A kept version opened becomes the working copy, so changes to it never touch the version itself.
    if (versionId !== "draft") shelfSaveSoon(0);
    drawShelf();
  } catch (e) {
    status("Could not open that from the shelf: " + lastLine(e), "bad");
  }
}

function shelfSaveSoon(wait = 1500) {
  if (!state.shelf.db || !state.shelf.song) return;
  clearTimeout(state.shelf.timer);
  state.shelf.timer = setTimeout(() => {
    const songId = state.shelf.song;
    if (!songId) return;
    const now = new Date().toISOString();
    const body = { kind: "draft", name: "Working copy", moves: JSON.parse(JSON.stringify(state.moves)), meta: { ...state.meta }, created: now, updated: now };
    shelfWrite(async () => {
      await state.shelf.db.doc(`${SHELF}/${songId}/versions/draft`).set(body);
      await state.shelf.db.doc(`${SHELF}/${songId}`).update({ updated: now });
      state.shelf.version = "draft";
      state.shelf.saved = now;
      if (state.shelf.listed === songId) await loadVersions(songId);
      drawShelf();
    });
  }, wait);
}

async function putOnShelf() {
  if (!state.bytes || !state.info) return;
  const title = state.meta.title || state.info.title || "Untitled";
  status("Putting " + title + " on the shelf…", "busy");
  await shelfWrite(async () => {
    const id = slugFor(title);
    const now = new Date().toISOString();
    const song = { title, score: await shelfUpload(state.bytes, state.filename), midi: state.midi ? await shelfUpload(state.midi, state.filename.replace(/\.[^.]+$/, "") + ".mid") : null, editions: [], created: now, updated: now };
    await state.shelf.db.doc(`${SHELF}/${id}`).set(song);
    // A song opened from a zip ("Download this song" on claude.ai or here): every version in it is kept on the
    // shelf too, and the practice kept in this browser for it goes with it. So the zip is needed only once.
    let kept = 0, practised = 0;
    for (const v of (state.zip && state.zip.versions) || []) {
      try {
        const r = JSON.parse(state.web.recipe_from_toml(v.text));
        if (v.name === "Working copy" && JSON.stringify(r.moves) === JSON.stringify(state.moves)) continue;   // it is the working copy
        await state.shelf.db.collection(`${SHELF}/${id}/versions`).add({ kind: "kept", name: v.name === "Working copy" ? "Working copy (from the zip)" : v.name, moves: r.moves,
          meta: { title: r.title || title, subtitle: r.subtitle || "", composer: r.composer || "" }, created: now, updated: now });
        kept++;
      } catch (e) { /* a version that cannot be read stays in the zip */ }
    }
    practised = await adoptLocalPractice(id);
    state.shelf.song = id;
    rememberLink();
    state.shelf.listed = id;
    $("shelf-songs").value = id;
    await loadVersions(id);
    status(title + " is on the shelf. Its working copy now saves itself." + (kept ? ` ${kept} version${kept === 1 ? "" : "s"} from the zip ${kept === 1 ? "is" : "are"} kept with it.` : "")
      + (practised ? " Your practice went with it." : ""));
  });
  shelfSaveSoon(0);
}

async function shelfAddMidi(bytes, name) {
  const songId = state.shelf.song;
  if (!state.shelf.db || !songId) return;
  await shelfWrite(async () => {
    await state.shelf.db.doc(`${SHELF}/${songId}`).update({ midi: await shelfUpload(bytes, name), updated: new Date().toISOString() });
  });
}

async function shelfAddEdition(bytes, name) {
  // An edited MuseScore file brought in is kept beside the earlier ones, and the result kept as a version.
  const songId = state.shelf.song;
  const song = currentSong();
  if (!state.shelf.db || !songId || !song) return;
  await shelfWrite(async () => {
    const file = await shelfUpload(bytes, name);
    await state.shelf.db.doc(`${SHELF}/${songId}`).update({ editions: [...(song.editions || []), file], updated: file.added });
  });
  await keepVersion(`Brought in: ${name.replace(/\.[^.]+$/, "")}`);
}

async function keepVersion(name) {
  const songId = state.shelf.song;
  if (!state.shelf.db || !songId) return;
  const now = new Date().toISOString();
  const body = { kind: "kept", name: name || "Kept " + new Date().toLocaleString(), moves: JSON.parse(JSON.stringify(state.moves)), meta: { ...state.meta }, created: now, updated: now };
  await shelfWrite(async () => {
    await state.shelf.db.collection(`${SHELF}/${songId}/versions`).add(body);
    await state.shelf.db.doc(`${SHELF}/${songId}`).update({ updated: now });
    state.shelf.listed = songId;
    $("shelf-songs").value = songId;
    await loadVersions(songId);
    drawShelf();
    status(`Kept as "${body.name}". It will not be written over.`);
  });
}

async function removeVersion(songId, version, button) {
  if (button.dataset.sure !== "1") {   // two clicks, so one slip removes nothing
    button.dataset.sure = "1";
    button.textContent = "Sure? Remove";
    setTimeout(() => { button.dataset.sure = ""; button.textContent = "Remove"; }, 4000);
    return;
  }
  await shelfWrite(async () => {
    await state.shelf.db.doc(`${SHELF}/${songId}/versions/${version.id}`).delete();
    await loadVersions(songId);
    drawShelf();
    status(`Removed "${version.name}" from the shelf.`);
  });
}

async function downloadSong() {
  const song = state.shelf.songs.find((s) => s.id === $("shelf-songs").value);
  if (!song) return;
  try {
    status("Gathering " + song.title + "…", "busy");
    const snap = await state.shelf.db.collection(`${SHELF}/${song.id}/versions`).get();
    const stem = song.title.replace(/[\\/:*?"<>|]+/g, " ").trim();
    const files = {};
    files[song.score.name] = await shelfFetch(song.score);
    if (song.midi) files[song.midi.name] = await shelfFetch(song.midi);
    for (const e of song.editions || []) files["MuseScore files/" + e.name] = await shelfFetch(e);
    const used = new Set();
    for (const d of snap.docs) {
      const v = d.data();
      let name = (v.kind === "draft" ? "Working copy" : v.name).replace(/[\\/:*?"<>|]+/g, " ").trim();
      while (used.has(name)) name += " (2)";
      used.add(name);
      const m = v.meta || {};
      files[`Versions/${stem} - ${name} (recipe).toml`] = state.web.recipe_to_toml(JSON.stringify(await versionMoves(v)), m.title || song.title, m.subtitle || "", m.composer || "");
    }
    // The practice kept with the song on the shelf goes too, so it can be added in on the practice page.
    const progress = {};
    try {
      for (const d of (await state.shelf.db.collection(`${SHELF}/${song.id}/practice`).get()).docs) progress[d.id] = d.data();
    } catch (e) { /* the song goes without it */ }
    if (Object.keys(progress).length || (hooks.practiceOut && song.id === state.shelf.song)) {
      const out = hooks.practiceOut ? await hooks.practiceOut() : { kind: "arranger-practice", version: 1, progress: {} };
      files["Practice/practice.json"] = JSON.stringify({ ...out, progress: { ...progress, ...out.progress } }, null, 1);
    }
    await save(stem + " (from the shelf).zip", zipFromTexts(files), "application/zip");
  } catch (e) {
    status("Could not gather the song: " + lastLine(e), "bad");
  }
}

$("shelf-put").addEventListener("click", putOnShelf);
$("shelf-keep").addEventListener("click", () => {
  $("shelf-name-row").hidden = false;
  $("shelf-name").value = "";
  $("shelf-name").focus();
});
const keepNamed = async () => {
  const name = $("shelf-name").value.trim();
  if (!name) { $("shelf-name").focus(); return; }
  $("shelf-name-row").hidden = true;
  clearTimeout(state.shelf.timer);
  shelfSaveSoon(0);
  await keepVersion(name);
};
$("shelf-name-ok").addEventListener("click", keepNamed);
$("shelf-name").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); keepNamed(); } if (e.key === "Escape") $("shelf-name-row").hidden = true; });
$("shelf-name-cancel").addEventListener("click", () => { $("shelf-name-row").hidden = true; });
$("shelf-download").addEventListener("click", downloadSong);
$("song-download").addEventListener("click", downloadHere);

// ---------------------------------------------------------------- style versions
//
// The song in a style, made two or three ways from the style cards, easiest first. On the shelf each one is
// kept as a version; otherwise they are listed here to try.

const styleState = { song: null, versions: [], open: null };

// A style goes to the version showing: the Instrumental, or the Accompaniment (its cards then change only the
// Accompaniment). A solo is for the Instrumental only.
const styleTarget = () => ($("view").value === "sing" ? "accompaniment" : "instrumental");
function drawStyleTarget() {
  const acc = styleTarget() === "accompaniment";
  $("style-go").textContent = acc ? "Make Accompaniment versions" : "Make Instrumental versions";
  $("style-solo").closest("label").hidden = acc;
  $("style-note").textContent = acc
    ? "Two or three versions of the Accompaniment in a style, easiest first. The Instrumental is not changed."
    : "Two or three versions of the Instrumental in a style, easiest first. The song's own riffs and bass figures stay. The Accompaniment is not changed.";
}

function refreshStyles() {
  if (!state.web || !state.info) return;
  drawStyleTarget();
  const pick = $("style-pick");
  if (!pick.options.length) {
    for (const [key, title] of JSON.parse(state.web.style_list())) pick.append(el("option", { value: key, text: title }));
  }
  $("style-go").disabled = false;
  // The section names change with the song; keep what was typed for the same song.
  let info;
  try { info = JSON.parse(state.web.style_sections(JSON.stringify(state.moves))); } catch (e) { return; }
  const songKey = state.filename + "|" + (state.shelf.song || "") + "|" + info.names.join("/");
  const solo = $("style-solo");
  const was = solo.value;
  solo.replaceChildren(el("option", { value: "", text: "no solo" }), ...info.names.map((n) => el("option", { value: n, text: n })));
  solo.value = info.names.includes(was) ? was : "";
  if (styleState.song !== songKey) {
    styleState.song = songKey;
    styleState.versions = [];
    $("style-where").value = info.default.join(", ");
    $("style-where").placeholder = info.names.length ? "the whole song" : "the whole song (this song names no sections)";
    drawStyles();
  }
}

function drawStyles() {
  const list = $("style-results");
  list.replaceChildren();
  for (const v of styleState.versions) {
    const open = styleState.open === v.key;
    list.append(el("li", { class: open ? "open" : "" },
      el("div", { text: v.name + (open ? " (open)" : "") }),
      el("div", { class: "says", text: v.error ? "Could not be made: " + v.error : v.says }),
      v.error ? null : el("button", { class: "btn small", type: "button", text: open ? "Open now" : "Try it", onclick: () => tryStyle(v) })));
  }
}

async function tryStyle(v) {
  styleState.open = v.key;
  state.meta = { ...state.meta, subtitle: v.name };
  await setMoves(v.moves);
  drawStyles();
  status(`${v.name}: ${v.did.length} style card${v.did.length === 1 ? "" : "s"} added. Undo puts the song back.`);
}

async function makeStyles() {
  const style = $("style-pick").value;
  const typed = $("style-where").value.split(/[,;]+/).map((x) => x.trim()).filter(Boolean);
  const solo = $("style-solo").value;
  status("Making versions…", "busy");
  await tick();
  let made;
  try {
    const target = styleTarget();
    made = JSON.parse(state.web.style_versions(JSON.stringify(state.moves), style, JSON.stringify(typed), target === "accompaniment" ? "" : solo, target));
  } catch (e) {
    status("Could not make the versions: " + lastLine(e), "bad");
    return;
  }
  styleState.versions = made;
  styleState.open = null;
  drawStyles();
  const good = made.filter((v) => !v.error);
  if (state.shelf.db && state.shelf.song && good.length) {
    // Keep each one on the shelf by name, so they are there to switch between on any computer.
    const songId = state.shelf.song;
    const now = new Date().toISOString();
    await shelfWrite(async () => {
      for (const v of good) {
        await state.shelf.db.collection(`${SHELF}/${songId}/versions`).add({ kind: "kept", name: v.name, moves: v.moves, meta: { ...state.meta, subtitle: v.name }, created: now, updated: now });
      }
      await loadVersions(songId);
      drawShelf();
    });
    status(`${good.length} versions made and kept on the shelf. Try each one here.`);
  } else {
    status(`${good.length} versions made. Try each one here` + (state.shelf.db ? "; put the song on the shelf to keep them." : "."));
  }
}

$("style-go").addEventListener("click", makeStyles);

boot();

// Eighths in the click (6/8, 9/8, 12/8): on unless turned off, and remembered.
try { if (localStorage.getItem("arranger.eighths") === "0") $("click-eighths").checked = false; } catch (e) { /* no storage here */ }
$("click-eighths").addEventListener("change", () => { try { localStorage.setItem("arranger.eighths", $("click-eighths").checked ? "1" : "0"); } catch (e) { /* no storage here */ } });
