// ---------------------------------------------------------------- the shelf and "Ask for a change" without claude.ai
//
// The practice page (a plain web address, where Chrome lets it hear the keyboard) has no claude.ai behind it.
// Two keys, pasted once on each computer and kept only in that browser, give it the same two things:
//
//   * A GitHub key: the song shelf lives in Tim's private repo (ARRANGER_CONFIG.songsRepo). The store below
//     answers the same calls as the claude.ai shelf (collection, doc, get, set, update, add, delete), so the shelf,
//     the practice and the sessions code is the same on both pages. Each document is one JSON file under db/,
//     each song file (score, MIDI, MuseScore) one file under files/, as it was loaded.
//   * A Claude API key: "Ask for a change" calls Claude directly, with the same tools as on claude.ai.
//
// Nothing here is used on the claude.ai page, which has its own shelf and asking.

const GH_KEYS = { github: "arranger.githubKey", claude: "arranger.claudeKey" };

function keyGet(which) { try { return localStorage.getItem(GH_KEYS[which]) || ""; } catch (e) { return ""; } }
function keySet(which, value) {
  try { value ? localStorage.setItem(GH_KEYS[which], value) : localStorage.removeItem(GH_KEYS[which]); } catch (e) { /* no storage */ }
}

function b64FromBytes(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(out);
}
function bytesFromB64(text) {
  const raw = atob(text.replace(/\s+/g, ""));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
const utf8 = { enc: new TextEncoder(), dec: new TextDecoder() };

function newId(n = 20) {
  const abc = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const r = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(r, (x) => abc[x % abc.length]).join("");
}

function storeError(message, code) { const e = new Error(message); e.code = code; return e; }

// ---------------------------------------------------------------- the GitHub store

function githubStore(repo, token) {
  const base = `https://api.github.com/repos/${repo}/contents/`;
  const shas = new Map();      // file path -> its sha on GitHub (needed to change or delete it)
  const docs = new Map();      // doc path -> data, as last read or written here
  const bySha = new Map();     // sha -> data, so an unchanged file is not fetched twice
  const listeners = [];        // live lists: { col, order, cb }
  let chain = Promise.resolve();
  let busyFiles = 0;           // saves under way
  const pending = new Map();   // doc path -> the write waiting to go (only the newest is sent)

  const fileOf = (docPath) => "db/" + docPath + ".json";
  const enc = (p) => p.split("/").map(encodeURIComponent).join("/");

  async function call(path, opts = {}, accept = "application/vnd.github+json") {
    let answer;
    try {
      answer = await fetch(base + enc(path), {
        ...opts,
        cache: "no-store",     // GitHub's answers may be cached for a minute; a song changed elsewhere must show
        headers: { Authorization: "Bearer " + token, Accept: accept, "X-GitHub-Api-Version": "2022-11-28", ...(opts.headers || {}) },
      });
    } catch (e) {
      throw storeError("GitHub cannot be reached. Is this computer online?", "offline");
    }
    if (answer.status === 401) throw storeError("GitHub refused the key. Paste a new one in the Song menu.", "bad_key");
    if (answer.status === 403 && answer.headers.get("x-ratelimit-remaining") === "0") throw storeError("GitHub says to slow down. Wait a few minutes.", "rate_limited");
    return answer;
  }

  async function readDoc(docPath) {
    const answer = await call(fileOf(docPath));
    if (answer.status === 404) { shas.delete(fileOf(docPath)); docs.delete(docPath); return null; }
    if (!answer.ok) throw storeError(`GitHub answered ${answer.status} for ${docPath}.`, "failed");
    const got = await answer.json();
    shas.set(fileOf(docPath), got.sha);
    const data = got.content ? JSON.parse(utf8.dec.decode(bytesFromB64(got.content))) : await readRawJson(fileOf(docPath));
    bySha.set(got.sha, data);
    docs.set(docPath, data);
    return data;
  }

  async function readRawJson(path) {
    const answer = await call(path, {}, "application/vnd.github.raw+json");
    if (!answer.ok) throw storeError(`GitHub answered ${answer.status} for ${path}.`, "failed");
    return JSON.parse(await answer.text());
  }

  async function putFile(path, base64, message) {
    for (let tries = 0; ; tries++) {
      const body = { message, content: base64 };
      if (shas.has(path)) body.sha = shas.get(path);
      const answer = await call(path, { method: "PUT", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
      if (answer.ok) { const got = await answer.json(); shas.set(path, got.content.sha); return got.content.sha; }
      // Changed elsewhere since it was read (or never read here): learn its sha and send again.
      if ((answer.status === 409 || answer.status === 422) && tries < 2) {
        const now = await call(path);
        if (now.ok) shas.set(path, (await now.json()).sha); else shas.delete(path);
        continue;
      }
      if (answer.status === 404) throw storeError(`The repo ${repo} was not found, or the GitHub key cannot write to it.`, "no_repo");
      throw storeError(`GitHub answered ${answer.status} when saving.`, "failed");
    }
  }

  async function deleteFile(path, message) {
    if (!shas.has(path)) {
      const now = await call(path);
      if (now.status === 404) return;
      shas.set(path, (await now.json()).sha);
    }
    const answer = await call(path, { method: "DELETE", body: JSON.stringify({ message, sha: shas.get(path) }), headers: { "Content-Type": "application/json" } });
    if (!answer.ok && answer.status !== 404) throw storeError(`GitHub answered ${answer.status} when removing.`, "failed");
    shas.delete(path);
  }

  // Writes go one at a time, in order. While a document waits its turn, a newer write to it replaces the older
  // one, so a working copy saved every few seconds makes one save, not twenty.
  function queue(docPath, data) {
    if (data === null) docs.delete(docPath); else docs.set(docPath, data);
    let job = pending.get(docPath);
    if (job) { job.data = data; return job.done; }
    job = { data };
    pending.set(docPath, job);
    job.done = chain = chain.catch(() => {}).then(async () => {
      pending.delete(docPath);
      busyFiles++;
      try {
        if (job.data === null) await deleteFile(fileOf(docPath), "Arranger: remove " + docPath);
        else await putFile(fileOf(docPath), b64FromBytes(utf8.enc.encode(JSON.stringify(job.data, null, 1))), "Arranger: save " + docPath);
      } finally { busyFiles--; }
    });
    tell(docPath);
    return job.done;
  }

  function tell(docPath) {
    // A list shown on the page is drawn again when a document in it changes here.
    const col = docPath.slice(0, docPath.lastIndexOf("/"));
    for (const l of listeners) if (l.col === col) l.cb(snapshotFromCache(col, l.order));
  }

  const asDoc = (id, data) => ({ id, data: () => data, exists: data != null });

  function sorted(list, order) {
    if (!order) return list;
    const [field, dir] = order;
    return list.sort((p, q) => {
      const a = p.data()[field] ?? "", b = q.data()[field] ?? "";
      return (a < b ? -1 : a > b ? 1 : 0) * (dir === "desc" ? -1 : 1);
    });
  }

  function snapshotFromCache(col, order) {
    const list = [];
    for (const [path, data] of docs) {
      if (data == null || path.slice(0, path.lastIndexOf("/")) !== col) continue;
      list.push(asDoc(path.slice(col.length + 1), data));
    }
    return { docs: sorted(list, order) };
  }

  async function readCollection(col, order) {
    const answer = await call("db/" + col);
    let entries = [];
    if (answer.ok) entries = await answer.json();
    else if (answer.status !== 404) throw storeError(`GitHub answered ${answer.status} for ${col}.`, "failed");
    if (!Array.isArray(entries)) entries = [];
    const seen = new Set();
    await Promise.all(entries.filter((e) => e.type === "file" && e.name.endsWith(".json")).map(async (e) => {
      const docPath = col + "/" + e.name.slice(0, -5);
      seen.add(docPath);
      shas.set(e.path, e.sha);
      if (pending.has(docPath)) return;             // a save from here is on its way: it wins
      let data = bySha.get(e.sha);
      if (data === undefined) {
        data = await readRawJson(e.path);
        bySha.set(e.sha, data);
      }
      docs.set(docPath, data);
    }));
    // Gone on GitHub (removed elsewhere), and not just written here.
    for (const path of [...docs.keys()]) {
      if (path.slice(0, path.lastIndexOf("/")) === col && !seen.has(path) && !pending.has(path)) docs.delete(path);
    }
    return snapshotFromCache(col, order);
  }

  function collection(col, order = null) {
    return {
      orderBy: (field, dir = "asc") => collection(col, [field, dir]),
      get: () => readCollection(col, order),
      onSnapshot(cb, onError) {
        const l = { col, order, cb };
        listeners.push(l);
        readCollection(col, order).then(cb, onError);
        return () => { const i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); };
      },
      async add(data) {
        const id = newId();
        queue(col + "/" + id, data);
        return { id };
      },
    };
  }

  function doc(docPath) {
    return {
      id: docPath.slice(docPath.lastIndexOf("/") + 1),
      async get() {
        const data = pending.has(docPath) ? docs.get(docPath) ?? null : await readDoc(docPath);
        return asDoc(docPath.slice(docPath.lastIndexOf("/") + 1), data);
      },
      set: (data) => queue(docPath, JSON.parse(JSON.stringify(data))),
      async update(part) {
        const now = docs.has(docPath) ? docs.get(docPath) : await readDoc(docPath);
        if (now == null) throw storeError("Nothing to change: " + docPath + " is not on the shelf.", "not_found");
        return queue(docPath, { ...now, ...JSON.parse(JSON.stringify(part)) });
      },
      delete: () => queue(docPath, null),
    };
  }

  // Song files, kept as they were loaded.
  const files = {
    async put(bytes) {
      const id = newId();
      busyFiles++;
      const done = chain = chain.catch(() => {}).then(() => putFile("files/" + id, b64FromBytes(bytes), "Arranger: add a song file"));
      try { await done; } finally { busyFiles--; }
      return id;
    },
    async get(id) {
      const answer = await call("files/" + id, {}, "application/vnd.github.raw+json");
      if (!answer.ok) throw storeError("A song file could not be fetched from GitHub (" + answer.status + ").", "failed");
      return new Uint8Array(await answer.arrayBuffer());
    },
  };

  // Is the key right, and does it reach the repo? Said in words.
  async function check() {
    let answer;
    try {
      answer = await fetch(`https://api.github.com/repos/${repo}`, { cache: "no-store", headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json" } });
    } catch (e) { return { ok: false, say: "GitHub cannot be reached. Is this computer online?" }; }
    if (answer.status === 401) return { ok: false, say: "GitHub refused that key. Check it was copied whole, or make a new one." };
    if (answer.status === 404 || answer.status === 403) return { ok: false, say: `The key cannot reach ${repo}. When making the key, choose that repo and allow Contents: Read and write.` };
    if (!answer.ok) return { ok: false, say: `GitHub answered ${answer.status}.` };
    const info = await answer.json();
    if (info.permissions && !info.permissions.push) return { ok: false, say: `The key can read ${repo} but not save to it. Allow Contents: Read and write.` };
    return { ok: true, say: "" };
  }

  return { collection, doc, files, check, busy: () => pending.size > 0 || busyFiles > 0, repo };
}

// ---------------------------------------------------------------- asking Claude with an API key
//
// Shaped like the claude.ai page's sample(prompt, { tools, signal, onText }) -> { text }: the same "Ask for a
// change" code runs on both pages. Claude may call the tools (look at bars, try changes) as many times as it
// needs, up to a limit; then its last words are the answer.

const CLAUDE_MODEL = "claude-sonnet-5-5";

function claudeSampler(apiKey) {
  return async function sample(prompt, { tools = [], signal, onText } = {}) {
    const defs = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
    const messages = [{ role: "user", content: prompt }];
    let text = "";
    for (let round = 0; round < 16; round++) {
      let answer;
      try {
        answer = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          signal,
          headers: {
            "content-type": "application/json",
            "x-api-key": apiKey,
            "anthropic-version": "2023-06-01",
            "anthropic-dangerous-direct-browser-access": "true",
          },
          body: JSON.stringify({ model: CLAUDE_MODEL, max_tokens: 8000, ...(defs.length ? { tools: defs } : {}), messages }),
        });
      } catch (e) {
        if (signal && signal.aborted) throw e;
        throw storeError("Claude cannot be reached. Is this computer online?", "offline");
      }
      if (!answer.ok) {
        let why = "";
        try { why = (await answer.json()).error.message || ""; } catch (e) { /* no words */ }
        if (answer.status === 401) throw storeError("Claude refused the API key. Paste it again in the Song menu.", "bad_key");
        if (answer.status === 429 || answer.status === 529) throw storeError("Claude is busy just now.", "rate_limited");
        if (/credit|billing/i.test(why)) throw storeError("The API account is out of credit. Add some at console.anthropic.com.", "no_credit");
        throw storeError(`Claude answered ${answer.status}${why ? ": " + why : ""}.`, "failed");
      }
      const got = await answer.json();
      const said = got.content.filter((b) => b.type === "text").map((b) => b.text).join("");
      if (said) { text = said; if (onText) onText(said); }
      const uses = got.content.filter((b) => b.type === "tool_use");
      if (got.stop_reason !== "tool_use" || !uses.length) return { text };
      messages.push({ role: "assistant", content: got.content });
      const results = [];
      for (const u of uses) {
        const tool = tools.find((t) => t.name === u.name);
        let content, is_error = false;
        try { content = tool ? String(await tool.execute(u.input)) : "No such tool."; }
        catch (e) { content = (e && e.message) || String(e); is_error = true; }
        results.push({ type: "tool_result", tool_use_id: u.id, content, is_error });
      }
      messages.push({ role: "user", content: results });
    }
    return { text };
  };
}

// ---------------------------------------------------------------- On this computer (Song menu)
//
// Shown on the practice page only. A key is checked when saved, then the page loads again with it.

async function setUpKeys() {
  if (globalThis.claude) return;                  // claude.ai has its own shelf and asking
  const repo = (window.ARRANGER_CONFIG || {}).songsRepo;
  $("keys-section").hidden = false;
  const show = () => {
    const gh = keyGet("github"), cl = keyGet("claude");
    $("key-github").value = ""; $("key-claude").value = "";
    $("key-github").placeholder = gh ? "Saved on this computer (paste a new one to change it)" : "github_pat_…";
    $("key-claude").placeholder = cl ? "Saved on this computer (paste a new one to change it)" : "sk-ant-…";
    $("key-github-say").textContent = gh ? `Your songs are kept in ${repo}.` : `Not set: songs stay in this browser only.`;
    $("key-claude-say").textContent = cl ? "Ask for a change works here." : "Not set: Ask for a change is off here.";
  };
  show();
  $("key-github-go").addEventListener("click", async () => {
    const key = $("key-github").value.trim();
    if (!key) { if (keyGet("github")) { keySet("github", ""); location.reload(); } return; }
    $("key-github-say").textContent = "Checking the key…";
    const got = await githubStore(repo, key).check();
    if (!got.ok) { $("key-github-say").textContent = got.say; return; }
    keySet("github", key);
    location.reload();
  });
  $("key-claude-go").addEventListener("click", async () => {
    const key = $("key-claude").value.trim();
    if (!key) { if (keyGet("claude")) { keySet("claude", ""); location.reload(); } return; }
    $("key-claude-say").textContent = "Checking the key…";
    try {
      await claudeSampler(key)("Answer with the one word: ready", {});
    } catch (e) {
      $("key-claude-say").textContent = (e && e.message) || String(e);
      return;
    }
    keySet("claude", key);
    location.reload();
  });
}
