// Talk to it. Tim says what he wants instead of clicking through the settings.
//
// Hearing him: Chrome's own speech recognition (it sends the sound to Google to be turned into words).
// Understanding him: plain practice commands are understood here, at once and for free ("loop the chorus",
// "slower", "left hand only", "drill bar 9"). Anything else goes to Claude, as Ask for a change does, with one
// more tool that sets up the page (bars, loop, speed, hands, mode, step…).
// Listening starts from the Talk button, or from the lowest key or the sustain pedal (Display menu).

const Talk = {
  rec: null,            // the speech recogniser while it is listening
  holding: false,       // the button, key or pedal is held down
  micOk: false,         // the microphone has been allowed once on this page
  trigger: "button",    // what else starts listening: "button", "key", "pedal" or "both"
  LOW_KEY: 21,          // the lowest A on an 88-key keyboard
  told: false,          // whether Tim has been told where the sound goes
  afterAsk: null,       // what Claude asked the page to start once its answer is in: "play", "listen" or "wait"

  available() { return !!(window.SpeechRecognition || window.webkitSpeechRecognition); },

  // ---------------------------------------------------------------- hearing him

  // Press and hold (the button, the lowest key or the pedal): listens while held. A quick click: listens until
  // Tim has said something and paused, or 12 seconds, or another click.
  async start(hold = false) {
    if (this.rec) { this.finish(); return; }
    if (!this.available()) { this.say("This browser can't turn speech into words. Use Google Chrome.", "bad"); return; }
    if (typeof player !== "undefined" && player.timer) pause();     // the microphone would hear the music
    this.holding = hold;
    this.startedAt = performance.now();
    this.heard = "";
    this.final = "";
    this.error = "";
    this.show(true);
    // Ask for the microphone first: Chrome's speech service often stops at once, without a word, when it may not use it.
    if (!this.micOk) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((t) => t.stop());
        this.micOk = true;
      } catch (e) {
        this.show(false);
        const why = e && e.name === "NotFoundError" ? "No microphone was found."
          : e && e.name === "NotAllowedError" ? "The microphone is blocked. In Chrome: click the icon at the left of the address, set Microphone to Allow, and reload. On the Mac: System Settings → Privacy & Security → Microphone → turn on Google Chrome."
          : "The microphone could not be opened" + (e && e.name ? ` (${e.name}).` : ".");
        this.say(why, "bad");
        return;
      }
      if (hold && !this.holding) { this.show(false); this.say("Ready: hold Talk (or click it) and speak."); return; }   // let go while Chrome asked
    }
    const R = window.SpeechRecognition || window.webkitSpeechRecognition;
    const rec = new R();
    rec.lang = "en-US";
    rec.interimResults = true;
    rec.continuous = true;          // keeps listening through a short pause; the page decides when to stop
    rec.maxAlternatives = 1;
    this.rec = rec;
    this.say(this.told ? "Listening… speak now." : "Listening… speak now. (Chrome sends what you say to Google to turn it into words.)");
    this.told = true;
    rec.onresult = (e) => {
      let all = "", final = "";
      for (const r of e.results) { all += r[0].transcript; if (r.isFinal) final += r[0].transcript; }
      this.heard = all.trim();
      this.final = final.trim();
      this.say("Heard: " + this.heard);
      // A click (not a hold): stop a moment after he stops talking.
      clearTimeout(this.quiet);
      if (!this.holding) this.quiet = setTimeout(() => this.finish(), 1400);
    };
    rec.onerror = (e) => {
      if (e.error === "aborted") return;
      this.error = e.error;
      const why = { "not-allowed": "The microphone is blocked. In Chrome: click the icon at the left of the address, set Microphone to Allow, and reload. On the Mac: System Settings → Privacy & Security → Microphone → turn on Google Chrome.",
                    "service-not-allowed": "Chrome's speech service isn't allowed here. Use the practice page in Google Chrome (not Brave, Arc or Edge).",
                    "no-speech": "I didn't hear anything. Try again, a little closer to the microphone.",
                    "audio-capture": "No microphone was found, or another app is using it.",
                    "network": "Chrome's speech service couldn't be reached. It needs Google Chrome itself (other browsers built on Chrome don't have it) and an internet connection that allows Google's speech service.",
                    "language-not-supported": "Chrome can't do English speech here." }[e.error];
      this.say((why || "Listening stopped") + ` (${e.error})`, "bad");
    };
    rec.onend = () => {
      const quick = performance.now() - this.startedAt < 1200;
      // Chrome sometimes ends by itself while he is still holding: start again, unless something went wrong.
      if (this.holding && !this.error && !quick && this.rec === rec && !this.stopping) { try { rec.start(); return; } catch (e) { /* fall through */ } }
      this.rec = null;
      this.stopping = false;
      clearTimeout(this.quiet);
      clearTimeout(this.limit);
      this.show(false);
      const words = (this.final || this.heard).trim();
      if (words) this.handle(words);
      else if (!this.error) this.say(quick ? "Listening stopped right away, without saying why. Is this Google Chrome? Try holding Talk while you speak." : "I didn't hear anything.", quick ? "bad" : "");
    };
    try { rec.start(); } catch (e) { this.rec = null; this.show(false); this.say("Couldn't start listening: " + e.message, "bad"); return; }
    this.limit = setTimeout(() => this.finish(), hold ? 30000 : 12000);
  },

  // Stop listening and use what was heard.
  finish() {
    if (!this.rec) return;
    this.holding = false;
    this.stopping = true;
    try { this.rec.stop(); } catch (e) { /* already stopped */ }
  },

  // Let go of the button, key or pedal.
  release() {
    if (!this.holding) return;
    // A press shorter than half a second was a click: keep listening until he pauses.
    if (performance.now() - this.startedAt < 500) { this.holding = false; return; }
    setTimeout(() => this.finish(), 300);       // the last word is often still on its way
  },

  show(on) {
    $("talk-go").classList.toggle("on", on);
    $("talk-go").textContent = on ? "Listening…" : "Talk";
  },

  // From the keyboard: the lowest key or the sustain pedal, held while talking. True when the message was used here.
  fromKeys(status, number, value) {
    const kind = status & 0xf0;
    const key = this.trigger === "key" || this.trigger === "both";
    const pedal = this.trigger === "pedal" || this.trigger === "both";
    if (key && number === this.LOW_KEY && (kind === 0x90 || kind === 0x80)) {
      if (kind === 0x90 && value > 0) this.start(true); else this.release();
      return true;                     // not a played note
    }
    if (pedal && kind === 0xb0 && number === 64) {
      if (value >= 64 && !this.pedalDown) { this.pedalDown = true; this.start(true); }
      if (value < 64 && this.pedalDown) { this.pedalDown = false; this.release(); }
      return true;
    }
    return false;
  },

  say(text, kind) { status(text, kind); },

  // ---------------------------------------------------------------- understanding him

  async handle(words) {
    if (!state.info) { this.say(`Heard "${words}", but no song is open.`); return; }
    const clauses = Talk.numbers(words.toLowerCase().replace(/[.!?]/g, ""))
      .replace(/ (at (?:\d+)(?: ?%| percent)(?: speed)?|at (?:full|half) speed|with (?:a |the )?click|with a count(?:-| )in)\b/g, ", $1")
      .split(/\s*(?:,|;|\band then\b|\bthen\b|\band\b)\s*/).filter(Boolean);
    const plan = clauses.map((c) => this.understand(c));
    if (plan.every(Boolean)) {
      const did = [];
      for (const step of plan) did.push(await step());
      this.say(`Heard "${words}": ${did.filter(Boolean).join(", ")}.`);
      return;
    }
    if (!state.sample) {
      const missed = clauses.filter((c, i) => !plan[i]).join('", "');
      this.say(`Heard "${words}". I didn't understand "${missed}". (Paste a Claude key under Song → On this computer, and I can understand more.)`);
      return;
    }
    this.say(`Heard "${words}". Asking Claude…`);
    $("ask-words").value = words;
    const turn = await ask();
    const go = this.afterAsk;
    this.afterAsk = null;
    if (turn) this.say([turn.claude, turn.note].filter(Boolean).join(" ") || "Done.");
    if (go) await this.begin(go);
  },

  // One clause → a step to do (resolving to what was done, in a few words), or null when not understood.
  understand(c) {
    c = Talk.numbers(c).replace(/^(?:please|can you|could you|let's|lets|i want to|i'd like to|now)\s+/, "").replace(/\s+please$/, "").trim();
    let m;
    const T = this;
    // Playing.
    if (/^(?:play|start|go|play it|start playing|from the top)$/.test(c)) return () => T.begin("play");
    if (/^(?:stop|stop playing|stop it|enough)$/.test(c)) return () => { if (player.timer) stopPlayback(); if (coach.wait) stopWait(false); return "stopped"; };
    if (/^(?:pause|hold on|wait)$/.test(c)) return () => { pause(); return "paused"; };
    if (/^(?:resume|go on|keep going|continue)$/.test(c)) return () => T.begin("play");
    if (/^(?:start over|from the beginning|back to the start)$/.test(c)) return () => { player.resume = null; stopPlayback(); return "back to the first bar"; };
    if (/^(?:listen|let me (?:hear|listen)(?: to)?(?: it| that)?|play it for me|show me how it goes)$/.test(c)) return () => T.begin("listen");
    if (/^(?:wait for me|follow me)$/.test(c)) return () => T.begin("wait");
    // Undo.
    if (/^(?:undo|put it back|go back)$/.test(c)) return () => { $("undo").click(); return "undone"; };
    // Speed.
    if (/^(?:slower|slow (?:it )?down|a bit slower)$/.test(c)) return () => T.speed(Number($("speed").value) - 10);
    if (/^(?:faster|speed (?:it )?up|a bit faster)$/.test(c)) return () => T.speed(Number($("speed").value) + 10);
    if (/^(?:full speed|normal speed|(?:at )?tempo)$/.test(c)) return () => T.speed(100);
    if (/^half speed$/.test(c)) return () => T.speed(50);
    if (/^at (?:full|half) speed$/.test(c)) return () => T.speed(c.includes("half") ? 50 : 100);
    if ((m = c.match(/^(?:at |speed )?(\d+)(?: ?%| percent)(?: speed)?$/))) return () => T.speed(Number(m[1]));
    // Loop, click, count-in.
    if (/^(?:loop(?: it| that| this)?|repeat(?: it)?|over and over)$/.test(c)) return () => T.check("loop", true, "looping");
    if (/^(?:stop looping|no loop|don't loop|loop off)$/.test(c)) return () => T.check("loop", false, "not looping");
    if (/^(?:click(?: on)?|metronome(?: on)?|(?:with|give me) (?:a |the )?click)$/.test(c)) return () => T.check("click", true, "click on");
    if (/^(?:click off|no click|metronome off|no metronome)$/.test(c)) return () => T.check("click", false, "click off");
    if (/^(?:count me in|count(?:-| )in(?: on)?|with a count(?:-| )in)$/.test(c)) return () => T.check("count-in", true, "count-in on");
    if (/^(?:no count(?:-| )in|count(?:-| )in off)$/.test(c)) return () => T.check("count-in", false, "count-in off");
    // Hands. "Left hand only": Tim plays the left hand; the page plays the right.
    if ((m = c.match(/^(?:(?:i'll |i will |let me )?(?:play )?(?:the )?(left|right) hand(?: only| alone)?|(left|right) hand)$/))) {
      const h = m[1] || m[2];
      return () => { T.select("listen-hand", h); T.select("hear", h === "left" ? "right" : "left"); return `you play the ${h} hand, the page plays the other`; };
    }
    if (/^(?:both hands|hands together)$/.test(c)) return () => { T.select("listen-hand", "both"); T.select("hear", "both"); return "both hands"; };
    if ((m = c.match(/^(?:you play|the page plays|page plays) (?:the )?(left|right) hand$/))) return () => { T.select("hear", m[1]); return `the page plays the ${m[1]} hand`; };
    if (/^(?:just the click|only the click|you play nothing)$/.test(c)) return () => { T.select("hear", "none"); return "the page plays only the click"; };
    // A drill: one bar, or a few, looped from slow.
    if ((m = c.match(/^drill (?:bars? )?(\d+)(?: (?:to|through|-) (\d+))?$/))) return () => { T.bars(+m[1], +(m[2] || m[1])); T.check("loop", true); T.speed(60); return `drilling bar${m[2] ? "s " + m[1] + "–" + m[2] : " " + m[1]} from 60%`; };
    // Bars.
    if ((m = c.match(/^(?:play |loop |practi[cs]e |go to )?(?:from )?bars? (\d+)(?: (?:to|through|till|until|-) (?:bar )?(\d+))?$/))) {
      return () => [T.bars(+m[1], m[2] ? +m[2] : (/^(?:from|go to)/.test(c) ? null : +m[1])), ...(c.startsWith("loop") ? [T.check("loop", true, "looping")] : [])].join(", ");
    }
    if (/^(?:the )?whole (?:song|thing)$|^everything$/.test(c)) return () => T.bars(1, null);
    // Sections: "the chorus", "verse 2", "the second chorus", with "loop", "play", "practise" in front or not.
    if ((m = c.match(/^(?:(play|loop|practi[cs]e|go to|listen to) )?(?:the )?(first |second |third |fourth |last )?([a-z][a-z -]*?)(?: (\d+))?$/))) {
      const found = T.section(m[3], m[2], m[4]);
      if (found) return () => {
        const done = [T.bars(found.first, found.last)];
        if (m[1] === "loop") done.push(T.check("loop", true, "looping"));
        return [`${found.name} (bars ${found.first}–${found.last}${found.guessed ? ", the page's guess" : ""})`, ...done.slice(1)].join(", ");
      };
    }
    // Modes and what to play.
    if ((m = c.match(/^(?:go to |switch to )?(practi[cs]e|improvi[sz]e|arrange)(?: mode)?$/))) {
      const mode = m[1].startsWith("practi") ? "practice" : m[1].startsWith("improvi") ? "improvise" : "arrange";
      return async () => { await setMode(mode); return mode; };
    }
    if (/^(?:the )?(?:accompaniment|lead sheet|sing and play|sing along)$/.test(c)) return () => T.view("sing", null, "the Accompaniment");
    if (/^(?:the )?(?:instrumental|full score|my arrangement)$/.test(c)) return () => T.view("full", null, "the Instrumental");
    if (/^sing(?: and play)?$|^let me sing$/.test(c)) return () => T.view("sing", "practice", "sing and play");
    if (/^(?:the )?(?:simplest|simple|easiest) bass(?: while i sing)?$|^just (?:the )?bass notes$/.test(c)) return () => T.view("sing", null, "left hand: bass notes only, held", { "lead-pattern": "roots" });
    if ((m = c.match(/^(?:keep |use )?(?:my arrangement|mine) (?:in |for )?bars? (\d+)(?: (?:to|through|-) (\d+))?$|^keep bars? (\d+)(?: (?:to|through|-) (\d+))? mine$/))) {
      const a = +(m[1] || m[3]), b = +(m[2] || m[4] || a);
      return () => { const now = $("sing-mine-bars").value.trim(); $("sing-mine-bars").value = (now ? now + ", " : "") + (a === b ? a : `${a}-${b}`); return T.view("sing", null, `my arrangement also in bar${a === b ? " " + a : "s " + a + "–" + b}`); };
    }
    if (/^(?:my arrangement where nobody sings|keep my intro)$/.test(c)) return () => { $("sing-mine").checked = true; return T.view("sing", null, "my arrangement where nobody sings"); };
    if (/^(?:comping everywhere|no arrangement|just comping)$/.test(c)) return () => { $("sing-mine").checked = false; $("sing-mine-bars").value = ""; return T.view("sing", null, "comping everywhere"); };
    if (/^(?:the )?songbook$|^(?:just )?(?:the )?(?:chords|chord names) and words(?: only)?$/.test(c)) return () => { T.check("sing-songbook", true); return T.view("sing", "practice", "chord names and words only"); };
    if (/^(?:play the tune|guide on|with the tune)$/.test(c)) return () => T.check("sing-guide", true, "the tune played quietly");
    if (/^(?:no tune|guide off|without the tune)$/.test(c)) return () => T.check("sing-guide", false, "no guide tune");
    if ((m = c.match(/^(?:key |move it |take it )?(up|down|lower|higher)(?: (\d+))?(?: (?:half )?steps?)?$/)) && $("view").value === "sing") {
      const n = (m[1] === "up" || m[1] === "higher" ? 1 : -1) * (+(m[2] || 1));
      return () => { T.select("sing-key", String(Math.max(-6, Math.min(6, (Number($("sing-key").value) || 0) + n)))); return `key ${$("sing-key").value > 0 ? "up " + $("sing-key").value : $("sing-key").value < 0 ? "down " + -$("sing-key").value : "as written"}`; };
    }
    if (/^(?:the )?scale$|^warm up$/.test(c)) return () => T.view("scale", "improvise", "the scale");
    if (/^(?:the )?solo loop$|^(?:let me )?(?:improvi[sz]e|solo|jam)(?: over (?:it|this))?$/.test(c)) return () => T.view("solo", "improvise", "the solo loop");
    const steps = { "trading phrases": 6, "trading": 6, "bebop": 8, "triad pairs": 9, "side slipping": 10, "going outside": 11, "chord by chord": 7, "pentatonic": 3, "chord tones": 4, "chord notes": 4, "decorate the tune": 5, "three notes": 2, "one note": 1 };
    if ((m = c.match(/^(?:step|level) (\d+)$/)) || steps[c.replace(/^(?:let's do |do )/, "")]) {
      const n = m ? +m[1] : steps[c.replace(/^(?:let's do |do )/, "")];
      return () => T.view("solo", "improvise", `step ${n}`, { "solo-step": n });
    }
    // A left-hand pattern by its name.
    const pat = [...$("lead-pattern").options].find((o) => o.textContent && (c === o.textContent.toLowerCase() || c.replace(/^(?:left hand )?/, "") === o.textContent.toLowerCase().split(":")[0]));
    if (pat) return () => T.view($("view").value === "solo" ? "solo" : "sing", null, `left hand: ${pat.textContent}`, { "lead-pattern": pat.value });
    // A session.
    if ((m = c.match(/^(?:start )?(?:a )?(\d+)(?: |-)?minutes?(?: session)?$|^i have (\d+) minutes$/))) {
      const n = +(m[1] || m[2]);
      return async () => { await setMode("practice"); $("session-min").value = n; $("session-go").click(); return `a ${n}-minute session`; };
    }
    return null;
  },

  // ---------------------------------------------------------------- doing it

  async begin(how) {
    if (how === "listen") { if (!player.timer) $("listen").click(); return "listening"; }
    if (how === "wait") { if (!coach.wait) startWait(); return "waiting for you"; }
    if (player.timer) stopPlayback();
    play();
    return "playing";
  },
  check(id, on, words) { if ($(id).checked !== on) { $(id).checked = on; $(id).dispatchEvent(new Event("change")); } return words; },
  select(id, value) { if ($(id).value !== value) { $(id).value = value; $(id).dispatchEvent(new Event("change")); } },
  speed(n) {
    n = Math.max(25, Math.min(110, Math.round(n / 5) * 5));
    $("speed").value = n;
    $("speed").dispatchEvent(new Event("input"));
    $("speed").dispatchEvent(new Event("change"));
    return `speed ${n}%`;
  },
  bars(first, last) {
    const n = (state.result && state.result.bars && state.result.bars.length) || Infinity;
    first = Math.max(1, Math.min(first, n));
    $("from-bar").value = first;
    $("to-bar").value = last ? Math.max(first, Math.min(last, n)) : "";
    $("from-bar").dispatchEvent(new Event("change"));
    $("to-bar").dispatchEvent(new Event("change"));
    return last ? (last === first ? `bar ${first}` : `bars ${first}–${last}`) : `from bar ${first}`;
  },
  async view(view, mode, words, choices) {
    if (!mode) mode = Object.keys(LAYOUT_MODES).find((k) => k !== "arrange" && LAYOUT_MODES[k].includes(view)) || null;
    if (mode && layout.mode !== mode && !LAYOUT_MODES[layout.mode].includes(view)) await setMode(mode);
    await setView(view, choices);
    return words;
  },

  // Claude's set_up_practice tool: the same steps as the spoken commands. Starting waits for its answer.
  async setUp(i) {
    const did = [];
    if (i.mode) { await setMode(i.mode); did.push(i.mode); }
    const choices = {};
    if (i.solo_step) choices["solo-step"] = i.solo_step;
    if (i.left_hand) choices["lead-pattern"] = i.left_hand;
    if (i.sing_right_hand) choices["sing-right"] = i.sing_right_hand;
    if (i.sing_key !== undefined) choices["sing-key"] = Math.max(-6, Math.min(6, i.sing_key));
    for (const [k, id] of [["sing_hold_pushes", "sing-hold"], ["sing_my_arrangement", "sing-mine"], ["sing_guide", "sing-guide"], ["sing_songbook", "sing-songbook"]]) {
      if (i[k] !== undefined) { $(id).checked = !!i[k]; did.push(`${id.replace("sing-", "")} ${i[k] ? "on" : "off"}`); }
    }
    if (i.sing_my_bars !== undefined) { $("sing-mine-bars").value = String(i.sing_my_bars); did.push(`my arrangement also in bars ${i.sing_my_bars || "(none)"}`); }
    const singing = Object.keys(i).some((k) => k.startsWith("sing_"));
    if (singing && !i.show && $("view").value !== "sing") i.show = "sing";
    if (i.show || Object.keys(choices).length || singing) did.push(await this.view(i.show || $("view").value, null, `showing ${i.show || $("view").value}`, choices));
    if (i.section) {
      const s = this.section(String(i.section).toLowerCase().replace(/\s+(\d+)$/, ""), null, (String(i.section).match(/(\d+)$/) || [])[1]);
      if (!s) return `There is no section called "${i.section}". Sections: ${this.sections().map((x) => x.name).join(", ") || "none"}.`;
      did.push(`${s.name}: ` + this.bars(s.first, s.last));
    } else if (i.first_bar) did.push(this.bars(i.first_bar, i.last_bar || null));
    if (i.loop !== undefined) did.push(this.check("loop", !!i.loop, i.loop ? "looping" : "not looping"));
    if (i.speed) did.push(this.speed(i.speed));
    if (i.click !== undefined) did.push(this.check("click", !!i.click, i.click ? "click on" : "click off"));
    if (i.count_in !== undefined) did.push(this.check("count-in", !!i.count_in, i.count_in ? "count-in on" : "count-in off"));
    if (i.page_plays) { this.select("hear", i.page_plays); did.push(`the page plays ${i.page_plays}`); }
    if (i.tim_plays) { this.select("listen-hand", i.tim_plays); did.push(`Tim plays ${i.tim_plays}`); }
    if (i.start) { this.afterAsk = i.start; did.push(`will ${i.start} after the answer`); }
    return "Done: " + (did.join("; ") || "nothing asked") + ".";
  },

  // The song's sections: the named ones, or the page's guess. Each {name, first, last, guessed}.
  sections() {
    try { return JSON.parse(state.web.song_sections()); } catch (e) { return []; }
  },
  section(name, which, number) {
    name = name.trim().replace(/s$/, "");
    if (!name || /^(?:it|this|that|bar|song)$/.test(name)) return null;
    const all = this.sections();
    const key = (s) => s.toLowerCase().replace(/\s+\d+$/, "").replace(/[^a-z ]/g, "").replace(/-/g, " ").trim();
    const want = name.replace(/-/g, " ");
    let hits = all.filter((s) => s.name.toLowerCase() === (number ? `${want} ${number}` : want));
    if (!hits.length) hits = all.filter((s) => key(s.name) === want || key(s.name).replace(/ /g, "") === want.replace(/ /g, ""));
    if (!hits.length) return null;
    const order = { "first ": 0, "second ": 1, "third ": 2, "fourth ": 3 };
    if (number && hits.length > 1 && !hits.some((s) => /\d$/.test(s.name))) return hits[+number - 1] || null;
    if (which === "last ") return hits[hits.length - 1];
    if (which) return hits[order[which]] || null;
    return hits[0];
  },

  // Spoken numbers to digits: "bar twenty one" → "bar 21". Up to 199 is plenty for bars and speeds.
  numbers(text) {
    const ones = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
                   thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
    const tens = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
    text = text.replace(/\b(to|too|two)\b(?= \d|\s*$)/g, (w, x, at, s) => (x === "two" ? "two" : x))     // keep "to" a word
      .replace(/\bfor\b(?=\s*$)/, "four");
    const out = [];
    const words = text.split(/\s+/);
    for (let i = 0; i < words.length; i++) {
      let w = words[i].replace(/-/g, " ");
      if (w.includes(" ")) { words.splice(i, 1, ...w.split(" ")); w = words[i]; }
      let n = null;
      if (w === "hundred" || w === "a" && words[i + 1] === "hundred") { /* handled below */ }
      if (words[i] === "one" && words[i + 1] === "hundred" || words[i] === "a" && words[i + 1] === "hundred") { n = 100; i++; }
      else if (tens[w] !== undefined) { n = tens[w]; if (ones[words[i + 1]] !== undefined && ones[words[i + 1]] < 10) { n += ones[words[i + 1]]; i++; } }
      else if (ones[w] !== undefined) n = ones[w];
      if (n === 100 && words[i + 1] === "and") i++;
      if (n === 100 && (tens[words[i + 1]] !== undefined || ones[words[i + 1]] !== undefined)) {
        const rest = Talk.numbers(words.slice(i + 1, i + 3).join(" ")).split(" ")[0];
        if (/^\d+$/.test(rest)) { n += +rest; i += tens[words[i + 1]] !== undefined && ones[words[i + 2]] !== undefined ? 2 : 1; }
      }
      out.push(n === null ? w : String(n));
    }
    // "verse two" stays "verse 2"; "bars five to twelve" becomes "bars 5 to 12".
    return out.join(" ").replace(/\b(\d+) (?:percent|per cent)\b/g, "$1 percent");
  },
};

// The keyboard's lowest key and the sustain pedal (practice.js asks first, before treating a message as a note).
hooks.midiFirst = (status, number, value) => Talk.fromKeys(status, number, value);

(function setUpTalk() {
  try { Talk.trigger = localStorage.getItem("arranger.talk") || "button"; } catch (e) { /* no storage here */ }
  $("talk-trigger").value = Talk.trigger;
  $("talk-trigger").addEventListener("change", () => {
    Talk.trigger = $("talk-trigger").value;
    try { localStorage.setItem("arranger.talk", Talk.trigger); } catch (e) { /* no storage here */ }
  });
  // Hold to talk, or click: pointer down starts, pointer up lets go (a short press counts as a click).
  const b = $("talk-go");
  b.addEventListener("pointerdown", (e) => { if (e.button !== 0) return; e.preventDefault(); b.setPointerCapture(e.pointerId); Talk.start(true); });
  b.addEventListener("pointerup", () => Talk.release());
  b.addEventListener("pointercancel", () => Talk.release());
  b.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); Talk.start(false); } });
  if (!Talk.available()) { $("talk-go").disabled = true; $("talk-go").title = "This browser can't turn speech into words. Use Chrome."; }
})();
