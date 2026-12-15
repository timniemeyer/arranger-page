// The page's layout: three modes, the Song menu and the display menu.
//
//   Practice   the song itself: today's session, what to play (the Instrumental or the Accompaniment), progress
//   Improvise  the solo loop and the scale, with today's session
//   Arrange    asking for a change, the cards, adding a move, styles
//
// The panel shows only what the mode needs (each section names its modes in data-modes). What the score shows is
// still the one #view select; the mode follows it, so a session that moves from the scale to the tune moves the
// mode too. Loaded last: uses app.js, lead.js and session.js.
"use strict";

// Two versions of each song, the same choice in Practice and in Arrange: the Instrumental (the arrangement, the
// piano plays everything) and the Accompaniment (Tim sings; the piano plays chords and bass, from Sing and play).
const LAYOUT_MODES = { practice: ["full", "sing"], improvise: ["solo", "scale"], arrange: ["full", "sing"] };
const VIEW_WORDS = {
  full: ["Instrumental", "The piano plays everything, tune included"],
  sing: ["Accompaniment", "You sing; the piano plays chords and bass"],
  solo: ["Solo loop", "Improvise while the left hand comps"],
  scale: ["Scale", "Warm up on the scale of the song's key"],
};
const layout = { mode: "practice", last: { practice: "full", improvise: "solo" } };

try {
  const kept = JSON.parse(localStorage.getItem("arranger.layout") || "{}");
  if (LAYOUT_MODES[kept.mode]) layout.mode = kept.mode;
  Object.assign(layout.last, kept.last || {});
} catch (e) { /* no storage here */ }

function layoutRemember() {
  try { localStorage.setItem("arranger.layout", JSON.stringify({ mode: layout.mode, last: layout.last })); } catch (e) { /* no storage here */ }
}

const modeOfView = (view, now) => (view === "solo" || view === "scale" ? "improvise" : now === "improvise" ? "practice" : now);

// Show a mode. Unless the view already belongs to it, the score is switched to the mode's view (the last one used).
async function setMode(mode) {
  if (!LAYOUT_MODES[mode]) return;
  layout.mode = mode;
  drawMode();
  layoutRemember();
  const view = $("view").value;
  if (!LAYOUT_MODES[mode].includes(view)) {
    // Practice and Arrange share one version: coming from Improvise, the last one used.
    const want = LAYOUT_MODES[mode].includes(layout.last.practice) ? layout.last.practice : LAYOUT_MODES[mode][0];
    if (!(await setView(want)) && want !== "full") await setView("full");
  }
  drawChoices();
}

function drawMode() {
  document.body.dataset.mode = layout.mode;
  for (const tab of document.querySelectorAll(".modes .mode")) tab.setAttribute("aria-selected", String(tab.dataset.mode === layout.mode));
}

// "What to play": the views that belong to this mode, as choices; the chosen one's settings sit under it.
function drawChoices() {
  const box = $("view-choices");
  box.after($("lead-opts"));          // out of the list first: redrawing it would drop it
  const views = LAYOUT_MODES[layout.mode];
  const now = $("view").value;
  box.replaceChildren(...views.map((v) => {
    const b = el("button", { type: "button", class: "choice" + (v === now ? " on" : ""), "aria-pressed": String(v === now),
      disabled: v !== "full" && $("view").disabled },
      el("span", { class: "name", text: VIEW_WORDS[v][0] }), el("span", { class: "what", text: VIEW_WORDS[v][1] }));
    b.addEventListener("click", () => { if (v !== $("view").value) setView(v); });
    return b;
  }));
  // The settings of the view showing go straight under its choice.
  const on = box.querySelector(".choice.on");
  if (on) on.after($("lead-opts"));
  else box.after($("lead-opts"));
}

// The view changed (by a choice, a session, or a song opening): the mode follows it.
hooks.viewChanged = () => {
  const view = $("view").value;
  if (view !== "full") layout.last[modeOfView(view, "practice")] = view;
  else layout.last.practice = "full";      // one version for Practice and Arrange
  const mode = modeOfView(view, layout.mode);
  if (mode !== layout.mode) { layout.mode = mode; drawMode(); }
  layoutRemember();
  drawChoices();
  if (typeof drawStyleTarget === "function") drawStyleTarget();
};

// A song opened: its remembered view may not belong to the mode the page is in.
const layoutInfoBefore = hooks.info;
hooks.info = (info) => {
  if (layoutInfoBefore) layoutInfoBefore(info);
  const view = $("view").value;
  if (layout.mode === "arrange" && !LAYOUT_MODES.arrange.includes(view)) { $("view").value = "full"; leadShowChoices(); }
  else layout.mode = modeOfView(view, layout.mode);
  drawMode();
  drawChoices();
};

for (const tab of document.querySelectorAll(".modes .mode")) tab.addEventListener("click", () => setMode(tab.dataset.mode));

// ---------------------------------------------------------------- the two menus

function menu(buttonId, menuId) {
  const button = $(buttonId), box = $(menuId);
  const show = (open) => {
    box.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
  };
  button.addEventListener("click", (e) => { e.stopPropagation(); show(box.hidden); });
  box.addEventListener("keydown", (e) => { if (e.key === "Escape") { show(false); button.focus(); } });
  // A click anywhere else closes it. A file chooser opened from it leaves it open until then.
  document.addEventListener("click", (e) => { if (!box.hidden && !box.contains(e.target) && e.target !== button) show(false); });
  return show;
}
const showSongMenu = menu("song-button", "song-menu");
menu("display-button", "display-menu");

// Choosing a starting recipe or a song from the shelf is done once chosen: the menu closes.
for (const id of ["starter", "shelf-songs"]) $(id).addEventListener("change", () => showSongMenu(false));

drawMode();
drawChoices();
