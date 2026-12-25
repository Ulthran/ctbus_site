/* eslint-disable no-undef, no-unused-vars, no-empty, ember/no-jquery, ember/no-global-jquery --
   plain browser script: it shares globals ($, esc, j, RC, factions) with index.html and is driven by inline onclick handlers */
// Editable armies and rosters: the Armies page, the army (collection) page, the Rosters page, the roster builder, and per-game rosters.
// Data lives in the /w store (DynamoDB behind a Lambda in production, a JSON file locally). Reference data
// (datasheets, enhancements, points) comes from the static /api/builder/<faction> files.
// Loaded before the main script; everything here is called after the page has initialised.

const escA = (s) =>
  esc(s == null ? "" : String(s))
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
const rid4 = () => Math.random().toString(36).slice(2, 6);
const slugify = (s) =>
  (
    String(s)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "x"
  ).slice(0, 40);
const newId = (name) => slugify(name) + "-" + rid4();
const newUid = () => "u" + Date.now().toString(36) + rid4();
const when = (t) => {
  try {
    return new Date(t).toLocaleString();
  } catch (e) {
    return t;
  }
};

// ---------------- store access
const BCACHE = {};
const builderData = (fid) =>
  BCACHE[fid] || (BCACHE[fid] = j("/api/builder/" + fid));
async function W(method, path, payload) {
  let r;
  try {
    r = await fetch(path, {
      method,
      cache: "no-store",
      credentials: "same-origin",
      redirect: "manual",
      headers: method === "GET" ? {} : { "content-type": "application/json" },
      body: method === "GET" ? undefined : JSON.stringify(payload),
    });
  } catch (e) {
    return { status: 0, data: { error: "network error" } };
  }
  if (r.type === "opaqueredirect")
    return { status: 401, data: { error: "signed out" } };
  let data = null;
  try {
    data = await r.json();
  } catch (e) {
    data = { error: "bad response" };
  }
  return { status: r.status, data };
}
async function wlist(kind) {
  const r = await W("GET", "/w/" + kind);
  if (r.status === 401) throw new Error("signed out");
  if (r.status !== 200)
    throw new Error((r.data && r.data.error) || "could not load");
  return r.data;
}
const wget = async (kind, id) => {
  const r = await W("GET", `/w/${kind}/${id}`);
  return r.status === 200 ? r.data : null;
};

// ---------------- generic edit session: one record, a draft, optimistic save, conflict + signed-out handling
const DKEY = (k, i) => `wh:draft:${k}:${i}`;
function edOpen(kind, id, rec, blank) {
  // rec = stored record or null (new). A draft saved in this browser is restored if it started from this same version.
  const version = rec ? rec.version : 0,
    body = rec ? rec.body : blank;
  const E = {
    kind,
    id,
    version,
    orig: JSON.stringify(body),
    draft: JSON.parse(JSON.stringify(body)),
    msg: "",
    banner: null,
    saving: false,
    restored: false,
    by: rec && rec.updated_by,
    at: rec && rec.updated_at,
  };
  try {
    const d = JSON.parse(localStorage[DKEY(kind, id)] || "null");
    if (d && d.version === version && JSON.stringify(d.body) !== E.orig) {
      E.draft = d.body;
      E.restored = true;
    }
  } catch (e) {}
  return E;
}
const edDirty = (E) => JSON.stringify(E.draft) !== E.orig;
function edPersist(E) {
  try {
    if (edDirty(E))
      localStorage[DKEY(E.kind, E.id)] = JSON.stringify({
        version: E.version,
        body: E.draft,
      });
    else delete localStorage[DKEY(E.kind, E.id)];
  } catch (e) {}
}
async function edSave(E) {
  if (E.saving) return;
  E.saving = true;
  E.msg = "Saving…";
  E.banner = null;
  E.render();
  const r = await W("PUT", `/w/${E.kind}/${E.id}`, {
    version: E.version,
    body: E.draft,
  });
  E.saving = false;
  if (r.status === 200) {
    E.version = r.data.version;
    E.orig = JSON.stringify(r.data.body);
    E.draft = JSON.parse(E.orig);
    E.by = r.data.updated_by;
    E.at = r.data.updated_at;
    E.msg = "Saved (version " + E.version + ")";
    E.restored = false;
    edPersist(E);
  } else if (r.status === 409) {
    E.msg = "";
    E.banner = { t: "conflict", cur: r.data.current };
  } else if (r.status === 401) {
    E.msg = "";
    E.banner = { t: "signed-out" };
  } else {
    E.msg = "";
    E.banner = {
      t: "error",
      text: (r.data && r.data.error) || "save failed (" + r.status + ")",
    };
  }
  E.render();
}
function edBanner(E, name) {
  const b = E.banner;
  if (!b) return "";
  if (b.t === "conflict") {
    const c = b.cur,
      mine = JSON.stringify(E.draft) !== E.orig;
    return `<div class="card warnbox"><b>Someone else saved this ${name} first.</b> ${c ? `${esc(c.updated_by)} saved version ${c.version} at ${esc(when(c.updated_at))}.` : "It was deleted."}
      ${mine ? "Your edits are still here and have not been lost." : ""}<div style="margin-top:6px">
      <button onclick="edTake('${E.kind}')">Take theirs (discard my edits)</button>
      ${c && mine ? `<button onclick="edOverwrite('${E.kind}')">Keep mine (overwrite theirs)</button>` : ""}</div></div>`;
  }
  if (b.t === "signed-out")
    return `<div class="card warnbox"><b>Your session has expired.</b> Your edits are kept in this browser. Open <a href="/" target=_blank rel=noopener>the site in a new tab</a> to sign in again, then press Save.</div>`;
  return `<div class="card warnbox">${esc(b.text)}</div>`;
}
const EDS = {}; // active session per kind, so inline handlers can find it
function edTake(kind) {
  const E = EDS[kind],
    c = E.banner.cur;
  if (!c) {
    location.hash = "#/";
    return;
  }
  E.version = c.version;
  E.orig = JSON.stringify(c.body);
  E.draft = JSON.parse(E.orig);
  E.banner = null;
  E.msg = "Loaded their version";
  edPersist(E);
  E.render();
}
function edOverwrite(kind) {
  const E = EDS[kind];
  E.version = E.banner.cur.version;
  E.banner = null;
  edSave(E);
}
async function edDelete(kind, back) {
  const E = EDS[kind];
  if (
    !confirm(
      "Delete this " +
        kind +
        "? Its history is kept, but it disappears from the site."
    )
  )
    return;
  const r = await W("DELETE", `/w/${E.kind}/${E.id}`, { version: E.version });
  if (r.status === 200) {
    try {
      delete localStorage[DKEY(E.kind, E.id)];
    } catch (e) {}
    location.hash = back;
  } else if (r.status === 409) {
    E.banner = { t: "conflict", cur: r.data.current };
    E.render();
  } else if (r.status === 401) {
    E.banner = { t: "signed-out" };
    E.render();
  } else {
    E.banner = {
      t: "error",
      text: (r.data && r.data.error) || "delete failed",
    };
    E.render();
  }
}
async function edHistory(kind) {
  const E = EDS[kind],
    box = $("#hist");
  if (!box || box.dataset.loaded) return;
  box.dataset.loaded = 1;
  box.innerHTML = "<span class=dim>loading…</span>";
  const r = await W("GET", `/w/${E.kind}/${E.id}/history`);
  box.innerHTML =
    r.status !== 200
      ? "<span class=dim>could not load history</span>"
      : `<table><tr><th>Version<th>Saved by<th>When<th></tr>${r.data
          .map(
            (h, i) =>
              `<tr><td>${h.version}${h.deleted ? " (deleted)" : ""}<td>${esc(h.updated_by)}<td>${esc(when(h.updated_at))}<td>${h.deleted ? "" : `<a href="javascript:edRestore('${kind}',${i})">load into editor</a>`}</tr>`
          )
          .join("")}</table>`;
  box._h = r.data;
}
function edRestore(kind, i) {
  const E = EDS[kind],
    h = $("#hist")._h[i];
  E.draft = JSON.parse(JSON.stringify(h.body));
  E.msg = "Loaded version " + h.version + " into the editor. Save to keep it.";
  edPersist(E);
  E.render();
}
addEventListener("beforeunload", (e) => {
  for (const E of Object.values(EDS))
    if (E && edDirty(E) && location.hash.includes(E.id)) {
      e.preventDefault();
      e.returnValue = "";
    }
});
const edBar = (E, back, delLabel) => `<div class=edbar>
  <button class=primary ${edDirty(E) && !E.saving ? "" : "disabled"} onclick="edSave(EDS['${E.kind}'])">Save</button>
  <button ${edDirty(E) ? "" : "disabled"} onclick="edDiscard('${E.kind}')">Discard changes</button>
  <a href="${back}">Done</a>
  <span class=dim>${esc(E.msg)}${edDirty(E) ? " <span class=warn>unsaved changes</span>" : ""}${E.restored ? " · restored an unsaved draft from this browser" : ""}</span>
  <span style="flex:1"></span>${E.version ? `<a href="javascript:edDelete('${E.kind}','${back}')" class=warn>${delLabel}</a>` : ""}</div>`;
function edDiscard(kind) {
  const E = EDS[kind];
  E.draft = JSON.parse(E.orig);
  E.restored = false;
  E.msg = "Changes discarded";
  edPersist(E);
  E.render();
}

// ---------------- Armies page (each player's collection)
async function home() {
  let cols;
  try {
    cols = await wlist("collection");
  } catch (e) {
    $("#main").innerHTML =
      `<h1>Armies</h1><p class=dim>${e.message === "signed out" ? 'Your session has expired. <a href="/">Reload to sign in again.</a>' : "Could not load the armies: " + esc(e.message)}</p>`;
    return;
  }
  const B = Object.fromEntries(
    await Promise.all(
      [...new Set(cols.map((c) => c.body.faction_id))].map(async (f) => [
        f,
        await builderData(f),
      ])
    )
  );
  const players = [...new Set(cols.map((c) => c.body.player || "—"))].sort();
  const card = (c) => {
    const own = c.body.owned.reduce((a, o) => a + o.models, 0);
    const byId = Object.fromEntries(
      B[c.body.faction_id].datasheets.map((d) => [d.id, d])
    );
    const pts = c.body.owned.reduce(
      (a, o) =>
        a +
        (byId[o.datasheet_id]
          ? RC.unitCost(byId[o.datasheet_id], o.models).pts
          : 0),
      0
    );
    return `<a class=rc href="#/army/${c.id}" style="text-decoration:none"><div style="font-size:16px;font-weight:700;color:var(--acc)">${esc(c.body.name || factions[c.body.faction_id])}</div>
      <div class=dim>${esc(factions[c.body.faction_id] || c.body.faction_id)}</div><div class=big>${own} models · ${pts} pts</div><div class=dim>${c.body.owned.length} units owned</div></a>`;
  };
  $("#main").innerHTML =
    `<h1>Armies</h1><p class=dim>Each player's full collection: every model they own. A <a href="#/rosters">roster</a> is what a player brings to one game, drawn from an army.</p>
  <details class=fold><summary>+ New army</summary><div class=card style="max-width:520px">${newArmyForm(players)}</div></details>
  ${
    players
      .map(
        (p) =>
          `<h2>${esc(p)}</h2><div class=grid>${cols
            .filter((c) => (c.body.player || "—") === p)
            .map(card)
            .join("")}</div>`
      )
      .join("") || "<p class=dim>No armies yet. Add one above.</p>"
  }`;
}
const gameName = (games, id) => {
  const g = games.find((x) => x.id === id);
  return g ? g.body.name || g.id : id;
};
function newArmyForm(players) {
  return `<label>Player <input id=na_player list=na_players placeholder="Alice"><datalist id=na_players>${(players || []).map((p) => `<option value="${escA(p)}">`).join("")}</datalist></label>
   <label>Faction <select id=na_faction>${Object.entries(factions)
     .sort((a, b) => a[1].localeCompare(b[1]))
     .map(([id, n]) => `<option value="${escA(id)}">${esc(n)}</option>`)
     .join("")}</select></label>
   <label>Name (optional) <input id=na_name placeholder="Space Wolves"></label>
   <p class=dim>Space Wolves, Blood Angels and the other chapters are all under Space Marines.</p>
   <button class=primary onclick="createArmy()">Create army</button> <span id=na_msg class=dim></span>`;
}
async function createArmy() {
  const player = $("#na_player").value.trim(),
    fid = $("#na_faction").value,
    name =
      $("#na_name").value.trim() ||
      (player ? player + "'s " : "") + factions[fid];
  if (!player) {
    $("#na_msg").textContent = "Enter a player name.";
    return;
  }
  const id = newId(player + "-" + factions[fid]);
  const r = await W("PUT", "/w/collection/" + id, {
    version: 0,
    body: { name, player, faction_id: fid, note: "", owned: [] },
  });
  if (r.status === 200) location.hash = "#/army/" + id;
  else
    $("#na_msg").textContent =
      r.status === 401
        ? "Session expired: reload the page to sign in."
        : (r.data && r.data.error) || "failed";
}

// ---------------- Army (collection) page
async function armyPage(cid) {
  const rec = await wget("collection", cid);
  if (!rec) {
    $("#main").innerHTML =
      '<h1>Army</h1><p class=dim>Not found, or your session has expired. <a href="#/">Back</a></p>';
    return;
  }
  const b = await builderData(rec.body.faction_id);
  const E = (EDS.collection = edOpen("collection", cid, rec, null));
  E.q = "";
  const byId = Object.fromEntries(b.datasheets.map((d) => [d.id, d]));
  E.render = () => {
    const d = E.draft,
      tot = d.owned.reduce((a, o) => a + o.models, 0);
    $("#main").innerHTML =
      `<p><a href="#/">← Armies</a></p><h1>${esc(d.name || "Army")}</h1><div class=dim>${esc(factions[d.faction_id])} · ${d.owned.length} units · ${tot} models owned${E.by ? " · last saved by " + esc(E.by) + " " + esc(when(E.at)) : ""}</div>
    ${edBanner(E, "army")}${edBar(E, "#/", "Delete army")}
    <div class=row><label>Name <input value="${escA(d.name)}" onchange="EDS.collection.draft.name=this.value;edPersist(EDS.collection);EDS.collection.render()"></label>
     <label>Player <input value="${escA(d.player)}" onchange="EDS.collection.draft.player=this.value;edPersist(EDS.collection);EDS.collection.render()"></label></div>
    <label>Note <input value="${escA(d.note)}" onchange="EDS.collection.draft.note=this.value;edPersist(EDS.collection)"></label>
    <h2>Models owned</h2><p class=dim>What you physically have. Rosters draw from this and warn if they use more than you own.</p>
    <table><tr><th>Datasheet<th style="width:110px">Models owned<th></tr>${
      d.owned
        .map((o, i) => {
          return `<tr><td><a href="#/datasheets/${escA(o.datasheet_id)}">${esc(o.name)}</a>
      <td><input type=number min=0 max=500 value="${o.models}" style="width:80px" oninput="EDS.collection.draft.owned[${i}].models=Math.max(0,Math.min(500,+this.value||0));edPersist(EDS.collection);edUpdateBar('collection')">
      <td><a href="javascript:edOwnedDel(${i})" title="remove">✕</a></tr>`;
        })
        .join("") ||
      "<tr><td colspan=3 class=dim>Nothing yet. Add datasheets below.</tr>"
    }</table>
    <h2>Add a datasheet</h2><input id=pick placeholder="Search ${esc(factions[d.faction_id])} datasheets…" value="${escA(E.q)}" oninput="EDS.collection.q=this.value;edPickOwned()" autocomplete=off><div id=picks></div>
    <details class=fold ontoggle="edHistory('collection')"><summary>Version history</summary><div id=hist></div></details>`;
    edPickOwned();
  };
  window.edOwnedDel = (i) => {
    E.draft.owned.splice(i, 1);
    edPersist(E);
    E.render();
  };
  window.edPickOwned = () => {
    const box = $("#picks");
    if (!box) return;
    const ql = E.q.trim().toLowerCase();
    const have = new Set(E.draft.owned.map((o) => o.datasheet_id));
    const row = (x) =>
      `<div class=pickrow><a href="javascript:edOwnedAdd('${x.id}')">+ ${esc(x.name)}</a> <span class=dim>${x.tiers.length ? "" + x.tiers.map((t) => esc(RC.tierText(t))).join(", ") : ""}${have.has(x.id) ? " · already owned" : ""}</span></div>`;
    const pool = ql
      ? b.datasheets.filter((x) => x.name.toLowerCase().includes(ql))
      : b.datasheets;
    box.innerHTML = !pool.length
      ? "<span class=dim>No match.</span>"
      : ql
        ? pool.slice(0, 25).map(row).join("")
        : groupByRole(pool, row);
  };
  window.edOwnedAdd = (id) => {
    const x = byId[id],
      ex = E.draft.owned.find((o) => o.datasheet_id === id);
    const min = (x.tiers.filter((t) => t.n != null)[0] || { n: 1 }).n;
    if (ex) ex.models += min;
    else E.draft.owned.push({ datasheet_id: id, name: x.name, models: min });
    edPersist(E);
    E.q = "";
    E.render();
  };
  E.render();
}
// number inputs update the draft live; refresh only the bits that depend on totals so typing keeps focus
function edUpdateBar(kind) {
  const E = EDS[kind];
  document.querySelectorAll(".edbar button").forEach((b) => {
    if (b.textContent == "Save") b.disabled = !edDirty(E) || E.saving;
    if (b.textContent.startsWith("Discard")) b.disabled = !edDirty(E);
  });
  if (E.totals) E.totals();
}

function newListForm(cid, col, b, lists, gameId) {
  const mine = lists.filter((l) => l.body.collection_id === cid);
  return `<label>Name <input id=nl_name placeholder="e.g. 2000 pts, or the game date"></label>
   <label>Detachment <select id=nl_det><option value="">— choose later —</option>${b.detachments.map((d) => `<option value="${escA(d.id)}">${esc(d.name)}</option>`).join("")}</select></label>
   <label>Start from <select id=nl_from><option value="empty">An empty list</option><option value="owned">Everything this army owns</option>${mine.map((l) => `<option value="copy:${escA(l.id)}">A copy of: ${esc(l.body.name || "Untitled")}</option>`).join("")}</select></label>
   <button class=primary onclick="createList('${escA(cid)}','${escA(gameId)}')">Create roster</button> <span id=nl_msg class=dim></span>`;
}
async function createList(cid, gameId) {
  const col = await wget("collection", cid);
  if (!col) {
    $("#nl_msg").textContent = "Army not found.";
    return;
  }
  const b = await builderData(col.body.faction_id),
    from = $("#nl_from").value,
    did = $("#nl_det").value,
    det = b.detachments.find((d) => d.id === did);
  let units = [];
  if (from === "owned")
    col.body.owned.forEach((o) => {
      const ds = b.datasheets.find((x) => x.id === o.datasheet_id);
      const mx = ds
        ? Math.max(1, ...ds.tiers.filter((t) => t.n != null).map((t) => t.n))
        : o.models;
      let left = o.models;
      while (left > 0) {
        const n = Math.min(left, mx);
        units.push({
          uid: newUid(),
          datasheet_id: o.datasheet_id,
          name: o.name,
          models: n,
          enhancement_id: "",
          enhancement: "",
          note: "",
          label: "",
          attached_to: "",
        });
        left -= n;
      }
    });
  if (from.startsWith("copy:")) {
    const src = await wget("list", from.slice(5));
    if (src) {
      const m = Object.fromEntries(
        src.body.units.map((u) => [u.uid, newUid()])
      );
      units = src.body.units.map((u) => ({
        ...u,
        uid: m[u.uid],
        attached_to: u.attached_to ? m[u.attached_to] || "" : "",
        options: (u.options || []).map((o) => ({ ...o })),
      }));
    }
  }
  const name = $("#nl_name").value.trim() || "New list",
    id = newId(col.body.player + "-" + name);
  const body = {
    name,
    collection_id: cid,
    player: col.body.player,
    faction_id: col.body.faction_id,
    detachment_id: did,
    detachment: det ? det.name : "",
    detachment_note: "",
    game: gameId || "",
    points_limit: 0,
    units,
  };
  const r = await W("PUT", "/w/list/" + id, { version: 0, body });
  if (r.status === 200) location.hash = `#/roster/${id}/edit`;
  else
    $("#nl_msg").textContent =
      r.status === 401
        ? "Session expired: reload the page to sign in."
        : (r.data && r.data.error) || "failed";
}

// ---------------- played games and automatic locking
const todayStr = () => {
  const d = new Date();
  return (
    d.getFullYear() +
    "-" +
    String(d.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(d.getDate()).padStart(2, "0")
  );
};
// A game has happened if it has a recorded ledger, or its date is before today.
async function playedGames(games) {
  const [gs, ledger] = await Promise.all([
    games || wlist("game").catch(() => []),
    j("/api/games").catch(() => []),
  ]);
  const s = new Set(
    ledger.flatMap((g) => (g.site_game ? [g.dir, g.site_game] : [g.dir]))
  );
  gs.forEach((g) => {
    if (g.body.date && g.body.date < todayStr()) s.add(g.id);
  });
  return s;
}
// Lock every unlocked roster whose game has happened. Returns {locked, failed:[{name, why}]}.
async function autoLock(lists, played) {
  const out = { locked: 0, failed: [] };
  for (const l of lists.filter(
    (x) => x.body.game && played.has(x.body.game) && !x.body.frozen
  )) {
    const e = await lockList(l.id, true);
    if (e) out.failed.push({ id: l.id, name: l.body.name, why: e });
    else out.locked++;
  }
  return out;
}
const autoLockNote = (a) =>
  (a.locked
    ? `<div class="card" style="border-left:3px solid #c9a227">🔒 ${a.locked} roster${a.locked > 1 ? "s" : ""} for games that have been played ${a.locked > 1 ? "were" : "was"} just locked at the current edition's points and stats.</div>`
    : "") +
  a.failed
    .map(
      (f) =>
        `<div class="card warnbox">⚠ "${esc(f.name)}" is for a game that has been played but could not be locked: ${esc(f.why)}</div>`
    )
    .join("");

// ---------------- ruleset version and locking
let RSET;
const rulesetNow = async () => {
  try {
    return (RSET = RSET || (await j("/api/meta")).ruleset);
  } catch (e) {
    return null;
  }
};
// A list is either live (priced from today's data) or locked (a snapshot of points and stats with the version it was priced under).
function versionBar(r, now, lid, played) {
  if (r.locked) {
    const v = r.version || {};
    return `<div class="card" style="border-left:3px solid #c9a227"><b>🔒 Locked</b> · ${esc(v.label || [v.edition, v.data_date].join(" "))} · locked ${esc(when(r.locked_at || ""))}
     <div class=dim>These points and stats will not change when the data is updated. ${played ? "This roster is for a game that has been played, so it stays locked. To reuse it, start a new roster as a copy of it." : `<a href="javascript:unlockList('${escA(lid)}')">Unlock</a> to edit it (it will re-price at current data).`}</div></div>`;
  }
  return `<div class="card" style="border-left:3px solid #4a6d8c"><b>Live</b> · priced with ${esc(now ? now.label : "current data")}
     <div class=dim>Prices and stats change when the data does. <a href="javascript:lockList('${escA(lid)}')">Lock points &amp; stats</a> to keep this roster as it is now. It locks itself once its game has been played.</div></div>`;
}
async function lockList(id, quiet) {
  const fail = (m) => {
    if (quiet) return m;
    alert(m);
  };
  const rec = await wget("list", id);
  if (!rec) return fail("Roster not found, or your session has expired.");
  const [b, now] = await Promise.all([
    builderData(rec.body.faction_id),
    rulesetNow(),
  ]);
  const ids = [...new Set(rec.body.units.map((u) => u.datasheet_id))],
    details = {};
  await Promise.all(
    ids.map(async (d) => {
      details[d] = await j("/api/datasheets/" + d).catch(() => null);
    })
  );
  const det = rec.body.detachment_id
    ? await j("/api/detachments/" + rec.body.detachment_id).catch(() => null)
    : null;
  if (det)
    for (const e of det.enhancements || [])
      for (const d of Object.values(details))
        if (d) {
          d.enhancements = d.enhancements || [];
          if (!d.enhancements.some((x) => x.name === e.name))
            d.enhancements.push(e);
        }
  let frozen;
  try {
    frozen = RC.freezeList(rec.body, b, details, now);
  } catch (e) {
    return fail(e.message);
  }
  const r = await W("PUT", "/w/list/" + id, {
    version: rec.version,
    body: { ...rec.body, frozen },
  });
  if (r.status === 200) {
    if (!quiet) roster(id);
    return null;
  }
  return fail(
    r.status === 409
      ? "Someone else just changed this roster. Reload the page and try again."
      : r.status === 401
        ? "Session expired: reload the page to sign in."
        : (r.data && r.data.error) || "Could not lock the roster"
  );
}
async function unlockList(id) {
  if (
    !confirm(
      "Unlock this list? Its points and stats will be re-priced with the current data, and the locked values are lost."
    )
  )
    return;
  const rec = await wget("list", id);
  if (!rec) return;
  const { frozen, ...body } = rec.body;
  const r = await W("PUT", "/w/list/" + id, { version: rec.version, body });
  if (r.status === 200) roster(id);
  else alert((r.data && r.data.error) || "Could not unlock");
}
async function lockGameLists(gid) {
  if (
    !confirm(
      "Lock every roster in this game? Their points and stats stop following data updates."
    )
  )
    return;
  const all = await wlist("list");
  const bad = [];
  for (const l of all.filter((x) => x.body.game === gid && !x.body.frozen)) {
    const e = await lockList(l.id, true);
    if (e) bad.push(l.body.name + ": " + e);
  }
  if (bad.length) alert("Could not lock:\n" + bad.join("\n"));
  location.reload();
}

// ---------------- List view (read-only, full datasheet detail) and the list builder
async function loadList(id) {
  const rec = await wget("list", id);
  if (!rec) return null;
  const [b, col, games] = await Promise.all([
    builderData(rec.body.faction_id),
    rec.body.collection_id ? wget("collection", rec.body.collection_id) : null,
    wlist("game"),
  ]);
  return { rec, b, col, games };
}
async function roster(id) {
  const L = await loadList(id);
  if (!L) {
    $("#main").innerHTML =
      '<h1>List</h1><p class=dim>Not found, or your session has expired. <a href="#/rosters">Back to rosters</a></p>';
    return;
  }
  let lockMsg = "";
  const played = await playedGames(L.games),
    isPlayed = !!(L.rec.body.game && played.has(L.rec.body.game));
  if (isPlayed && !L.rec.body.frozen) {
    const e = await lockList(id, true);
    if (!e) return roster(id);
    lockMsg = e;
  }
  const { rec, b, col, games } = L,
    r = RC.resolveList(rec.body, b),
    roles = Object.entries(r.by_role).sort((x, y) => y[1] - x[1]);
  {
    const byU = Object.fromEntries(r.units.map((u) => [u.uid, u]));
    r.units = RC.groupOrder(rec.body)
      .map((i) => byU[rec.body.units[i].uid])
      .filter(Boolean);
  }
  const [sheets, detail, rules, now] = await Promise.all([
    r.locked
      ? r.units.map(() => null)
      : Promise.all(
          r.units.map((u) =>
            j("/api/datasheets/" + u.datasheet_id).catch(() => null)
          )
        ),
    rec.body.detachment_id
      ? j("/api/detachments/" + rec.body.detachment_id).catch(() => null)
      : null,
    j("/api/rules?kind=army&faction=" + rec.body.faction_id + "&full=1").catch(
      () => []
    ),
    rulesetNow(),
  ]);
  r.units.forEach((u, i) => {
    u.faction_id = rec.body.faction_id;
    if (r.locked) return; // a locked list shows the stats it was locked with, not today's datasheet
    const d = sheets[i] || {};
    u.weapons = d.weapons || [];
    u.abilities = d.abilities || [];
    u.keywords = (d.keywords || []).map((k) => k.keyword).filter(Boolean);
    if (!u.keywords.length)
      u.keywords = b.datasheets.find((x) => x.id === u.datasheet_id).kw;
    const e = u.enhancement
      ? (d.enhancements || [])
          .concat((detail && detail.enhancements) || [])
          .find((x) => x.name === u.enhancement)
      : null;
    u.enhancement_text = e ? e.description : null;
    u.profile = {
      ...u.profile,
      Ld: ((d.models || [])[0] || {}).Ld,
      inv_sv_descr: ((d.models || [])[0] || {}).inv_sv_descr,
    };
  });
  const maxT = Math.max(0, ...r.units.map((u) => +u.profile.T || 0)),
    avgW = r.models ? (r.wounds / r.models).toFixed(1) : 0,
    lid = rec.id;
  const warns = r.locked
    ? []
    : [
        ...r.flags,
        ...RC.legalityWarnings(rec.body, b),
        ...RC.ownedWarnings(rec.body, col && col.body, b),
      ];
  const uidName = Object.fromEntries(
    r.units.map((u) => [u.uid, RC.unitLabel(u)])
  );
  const p = rec.body;
  $("#main").innerHTML =
    `<p><a href="#/rosters">← Rosters</a>${col ? ` · <a href="#/army/${escA(col.id)}">${esc(col.body.name)}</a>` : ""}</p>
  <h1>${esc(p.player ? p.player + " · " : "")}${esc(p.name || "List")}</h1><div class=dim>${esc(factions[p.faction_id])} · ${esc(p.detachment || "no detachment")} ${p.detachment_note ? "· " + esc(p.detachment_note) : ""}${p.game ? ' · <a href="#/games/' + escA(p.game) + '">' + esc(gameName(games, p.game)) + "</a>" : ""}</div>
  ${versionBar(r, now, lid, isPlayed)}${lockMsg ? `<div class="card warnbox">⚠ This roster is for a game that has been played but could not be locked: ${esc(lockMsg)}</div>` : ""}
  <p>${r.locked ? "" : `<a class=btn href="#/roster/${lid}/edit">Edit this roster</a> `}<span class=dim>last saved by ${esc(rec.updated_by)} ${esc(when(rec.updated_at))}</span></p>
  ${warns.length ? `<div class="card warnbox">${warns.map((w) => `<div>⚠ ${esc(w)}</div>`).join("")}</div>` : ""}
  <details class=rules style="margin:8px 0"><summary><b>Army rules &amp; detachment rules</b> <span class=dim>(${esc(p.detachment || "")})</span></summary>
   <h3 style="margin:8px 0 4px">Army rules</h3>${rules.map((a) => `<div class=card><b>${esc(a.title)}</b><div>${a.html}</div></div>`).join("") || "<p class=dim>None found.</p>"}
   <h3 style="margin:8px 0 4px">Detachment rules${p.detachment ? " — " + esc(p.detachment) : ""}</h3>${((detail && detail.abilities) || []).map((a) => `<div class=card><b>${esc(a.name)}</b><div>${a.description}</div></div>`).join("") || "<p class=dim>None found.</p>"}
  </details>
  <div class=kpis>${kpi("Points", r.points + (p.points_limit ? " / " + p.points_limit : ""))}${kpi("Units", r.units_count)}${kpi("Models", r.models)}${kpi("Total wounds", r.wounds)}${kpi("Avg W/model", avgW)}${kpi("Max T", maxT)}${r.approx_points ? kpi("≈ Pts approx", r.approx_points) : ""}</div>
  <p><a href="#/stratagems/${lid}">Stratagems for this list →</a></p>
  <h2>Units <a href="javascript:expandAll()" style="font-size:12px;font-weight:normal">expand / collapse all</a></h2><table><tr><th>Unit<th>Models<th>M<th>T<th>Sv<th>Inv<th>FNP<th>W<th>OC<th>Pts</tr>
  ${
    r.units
      .map(
        (
          u,
          i
        ) => `<tr class=link onclick="toggleRow(${i})"><td><span class=chev id=ch${i}>▸</span>${u.attached_to && uidName[u.attached_to] ? `<span class=dim>↳ ${u.joins ? "joins" : "leads"} ${esc(uidName[u.attached_to])} · </span>` : ""}<span class=uname>${esc(u.label || u.name)}</span>${u.label ? ` <span class=dim>${esc(u.name)}</span>` : ""}${u.enhancement ? ` <span class=kw>${esc(u.enhancement)} +${u.enhancement_points}</span>` : ""}${u.note ? `<div class=dim>${esc(u.note)}</div>` : ""}${(u.options || []).length ? `<div class=dim>Wargear: ${u.options.map((o) => `<span title="${escA(o.text)}">${esc(RC.optionShort(o))}</span>`).join(", ")}</div>` : ""}
   <td>${u.models}<td>${esc(u.profile.M)}<td>${esc(u.profile.T)}<td>${esc(u.profile.Sv)}<td>${invCell(u.profile, u.abilities)}<td>${fnpCell(u.abilities, grantedFnp(r.units, u))}<td>${esc(u.profile.W)}<td>${esc(u.profile.OC)}<td>${ptsCell(u)}
   <tr class=det id=d${i} style="display:none"><td colspan=10>${unitDetail(u, lid)}`
      )
      .join("") ||
    '<tr><td colspan=10 class=dim>No units yet. <a href="#/roster/' +
      lid +
      '/edit">Add some</a>.'
  }
   <tr><th colspan=9>Total<th>${r.points}</tr></table>
  <p class=dim>≈ = size isn't a legal squad size, so points are pro-rated. ${r.locked ? "Points and stats are as they were when this list was locked. Army and detachment rules above are the current ones." : "Points follow the Munitorum Field Manual as of the data date above (Wahapedia 11th-edition export)."}</p>`;
}

// Browse-all support for the datasheet pickers: units grouped by battlefield role
const ROLE_ORDER = [
  "Epic Hero",
  "Character",
  "Battleline",
  "Infantry",
  "Mounted",
  "Walker",
  "Vehicle",
  "Monster",
  "Beast",
  "Swarm",
  "Dedicated Transports",
  "Transport",
  "Artillery",
  "Aircraft",
  "Titanic",
  "Fortifications",
];
const roleRank = (r) => {
  const i = ROLE_ORDER.findIndex((k) => (r || "").includes(k));
  return i < 0 ? ROLE_ORDER.length : i;
};
function groupByRole(pool, row) {
  const g = {};
  pool.forEach((x) =>
    (g[x.role || "Other"] = g[x.role || "Other"] || []).push(x)
  );
  return Object.keys(g)
    .sort((a, b) => roleRank(a) - roleRank(b) || a.localeCompare(b))
    .map(
      (r) =>
        `<details class=fold open><summary>${esc(r)} <span class=dim>(${g[r].length})</span></summary>${g[r].map(row).join("")}</details>`
    )
    .join("");
}
async function listEditor(id) {
  const L = await loadList(id);
  if (!L) {
    $("#main").innerHTML =
      '<h1>List</h1><p class=dim>Not found, or your session has expired. <a href="#/rosters">Back to rosters</a></p>';
    return;
  }
  const played = await playedGames(L.games),
    isPlayed = !!(L.rec.body.game && played.has(L.rec.body.game));
  if (isPlayed && !L.rec.body.frozen) {
    location.hash = "#/roster/" + id;
    return;
  } // the roster view locks it
  if (L.rec.body.frozen) {
    $("#main").innerHTML =
      `<p><a href="#/roster/${escA(id)}">← Roster</a></p><h1>${esc(L.rec.body.name)}</h1><div class="card warnbox">This roster is locked (${esc(L.rec.body.frozen.version.label || "")}). ${isPlayed ? "Its game has been played, so it stays locked." : `<a href="javascript:unlockList('${escA(id)}')">Unlock it</a> to edit; it will then re-price at current data.`}</div>`;
    return;
  }
  const { rec, b, col, games } = L,
    E = (EDS.list = edOpen("list", id, rec, null));
  E.q = "";
  E.onlyOwned = !!col;
  const byId = Object.fromEntries(b.datasheets.map((d) => [d.id, d]));
  const detOf = () => b.detachments.find((d) => d.id === E.draft.detachment_id);
  E.totals = () => {
    const r = RC.resolveList(E.draft, b),
      lim = E.draft.points_limit,
      warns = [
        ...r.flags,
        ...RC.legalityWarnings(E.draft, b),
        ...RC.ownedWarnings(E.draft, col && col.body, b),
      ];
    const t = $("#tot");
    if (!t) return;
    t.innerHTML = `<div class=kpis>${kpi("Points", `<span style="color:${lim && r.points > lim ? "#c0504d" : "inherit"}">${r.points}</span>${lim ? " / " + lim : ""}`)}${kpi("Units", r.units_count)}${kpi("Models", r.models)}${lim ? kpi(r.points > lim ? "Over by" : "Left", Math.abs(lim - r.points)) : ""}</div>
      ${lim ? `<div class=bar><i style="width:${Math.min(100, (r.points / lim) * 100)}%;background:${r.points > lim ? "#c0504d" : "#6aa84f"}"></i><i style="flex:1;background:#2a2f38"></i></div>` : ""}
      ${warns.map((w) => `<div class=warn>⚠ ${esc(w)}</div>`).join("")}`;
    r.units.forEach((u) => {
      const c = document.getElementById("pt-" + u.uid);
      if (c) c.innerHTML = ptsCell(u);
    });
  };
  E.render = () => {
    const d = E.draft,
      r = RC.resolveList(d, b),
      ru = Object.fromEntries(r.units.map((x) => [x.uid, x])),
      det = detOf(),
      enhs = det ? det.enh : [];
    $("#main").innerHTML =
      `<p><a href="#/roster/${id}">← View list</a></p><h1>Editing: ${esc(d.name || "list")}</h1><div class=dim>${esc(d.player)} · ${esc(factions[d.faction_id])}${E.by ? " · last saved by " + esc(E.by) + " " + esc(when(E.at)) : " · new, not saved yet"}</div>
    ${edBanner(E, "list")}${edBar(E, "#/roster/" + id, "Delete roster")}<div id=tot></div>
    <div class=row><label>List name <input value="${escA(d.name)}" onchange="EDS.list.draft.name=this.value;edPersist(EDS.list);EDS.list.render()"></label>
     <label>Detachment <select onchange="edSetDet(this.value)"><option value="">— none —</option>${b.detachments.map((x) => `<option value="${escA(x.id)}" ${x.id === d.detachment_id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>
     <label>Points limit <input type=number min=0 max=10000 step=250 value="${d.points_limit || ""}" placeholder="none" onchange="EDS.list.draft.points_limit=Math.max(0,Math.min(10000,+this.value||0));edPersist(EDS.list);EDS.list.totals();edUpdateBar('list')"></label>
     <label>Game <select onchange="EDS.list.draft.game=this.value;edPersist(EDS.list);edUpdateBar('list')"><option value="">— none —</option>${games.map((g) => `<option value="${escA(g.id)}" ${g.id === d.game ? "selected" : ""}>${esc(g.body.name || g.id)}${g.body.date ? " (" + esc(g.body.date) + ")" : ""}</option>`).join("")}</select></label></div>
    <h2>Units</h2><p class=dim>Give identical units their own names. Leaders (characters with a Leader ability) can be attached to a unit from the dropdown under their name; attached units are shown indented and checked for legality.</p>
    <table><tr><th>Unit<th style="width:110px">Models<th>Enhancement<th>Note<th style="width:70px">Pts<th style="width:90px"></tr>${
      RC.groupOrder(d)
        .map((i) => {
          const u = d.units[i],
            ds = byId[u.datasheet_id],
            sizes = ds
              ? ds.tiers
                  .filter((t) => t.n != null)
                  .map(
                    (t) =>
                      t.n +
                      " → " +
                      t.cost +
                      (t.later.length
                        ? " (" +
                          t.later.map((l) => l[0] + "+: " + l[1]).join(", ") +
                          ")"
                        : "")
                  )
                  .join(", ")
              : "",
            att =
              !!u.attached_to && d.units.some((x) => x.uid === u.attached_to);
          const opts = enhs.slice();
          if (u.enhancement_id && !opts.some((e) => e.id === u.enhancement_id))
            opts.push({
              id: u.enhancement_id,
              name: u.enhancement + " (other detachment)",
              cost: 0,
            });
          const hosts = RC.attachHosts(d, u, b),
            dupU =
              d.units.filter((x) => x.datasheet_id === u.datasheet_id).length >
              1;
          const top = d.units.filter((x) => !x.attached_to).map((x) => x.uid),
            ti = top.indexOf(u.uid);
          return `<tr style="${att ? "background:#1b1e24" : ""}"><td style="${att ? "padding-left:28px" : ""}">${att ? "<span class=dim>↳ </span>" : ""}<a href="#/datasheets/${escA(u.datasheet_id)}">${esc(u.name)}</a><div class=dim style="font-size:11px">${esc(sizes)}</div>
        ${dupU ? `<div style="font-size:12px">Name (identical units) <input value="${escA(u.label)}" placeholder="e.g. ${escA(u.name)} A" style="width:200px;margin:2px 0" onchange="edLabel(${i},this.value)"></div>` : ""}
        ${ds && ds.joins && ds.joins.length && !hosts.length && !att ? `<div class=dim style="font-size:12px">Can join a unit led by a ${esc(ds.joins.join(" "))} model: attach one to a unit first.</div>` : ""}
        ${ds ? `<details class=fold style="margin:2px 0" ${E.openOpts.has(u.uid) ? "open" : ""} ontoggle="edOpts(${i},this)"><summary class=dim style="font-size:12px" id="opsum-${escA(u.uid)}">${optSummary(u)}</summary><div id="op-${escA(u.uid)}"></div></details>` : ""}
        ${hosts.length || att ? `<div style="font-size:12px">Attached to <select style="width:auto;margin:2px 0" onchange="edAttach(${i},this.value)"><option value="">— not attached —</option>${hosts.map((h) => `<option value="${escA(h.uid)}" ${h.uid === u.attached_to ? "selected" : ""}>${esc(RC.unitLabel(h))}</option>`).join("")}</select></div>` : ""}
      <td><input type=number min=1 max=500 value="${u.models}" style="width:80px" oninput="edModels(${i},this.value)">
      <td><select onchange="edEnh(${i},this.value)"><option value="">—</option>${opts.map((e) => `<option value="${escA(e.id)}" ${e.id === u.enhancement_id ? "selected" : ""}>${esc(e.name)} (${e.cost})</option>`).join("")}</select>
      <td><input value="${escA(u.note)}" onchange="EDS.list.draft.units[${i}].note=this.value;edPersist(EDS.list);edUpdateBar('list')">
      <td id="pt-${escA(u.uid)}">${ptsCell(ru[u.uid] || { points: 0 })}<td style="white-space:nowrap">${att ? "" : `<a href="javascript:edMove(${i},-1)" title="move up" style="${ti > 0 ? "" : "opacity:.25"}">▲</a> <a href="javascript:edMove(${i},1)" title="move down" style="${ti < top.length - 1 ? "" : "opacity:.25"}">▼</a> `}<a href="javascript:edDup(${i})" title="add another copy">⧉</a> <a href="javascript:edDel(${i})" title="remove">✕</a></tr>`;
        })
        .join("") ||
      "<tr><td colspan=6 class=dim>No units yet. Add some below.</tr>"
    }</table>
    <h2>Add a unit</h2>
    <div style="display:flex;gap:12px;align-items:center"><input id=pick style="flex:1" placeholder="Search ${esc(factions[d.faction_id])} datasheets… (or browse below)" value="${escA(E.q)}" oninput="EDS.list.q=this.value;edPick()" autocomplete=off>
     ${col ? `<label style="white-space:nowrap"><input type=checkbox style="width:auto" ${E.onlyOwned ? "checked" : ""} onchange="EDS.list.onlyOwned=this.checked;edPick()"> only units in my army</label>` : ""}</div><div id=picks></div>
    <details class=fold ontoggle="edHistory('list')"><summary>Version history</summary><div id=hist></div></details>
    <p class=dim>Points are Wahapedia's; the Munitorum Field Manual is authoritative. ≈ = not a legal squad size, so points are pro-rated.</p>`;
    E.totals();
    edPick();
    E.draft.units.forEach((u, i) => E.openOpts.has(u.uid) && optFill(i));
  };
  window.edSetDet = (v) => {
    const x = b.detachments.find((d) => d.id === v);
    E.draft.detachment_id = v;
    E.draft.detachment = x ? x.name : "";
    edPersist(E);
    E.render();
  };
  // wargear options: free text from the datasheet; the roster records how many models take each one
  E.openOpts = new Set();
  E.optLists = {};
  const optSummary = (u) =>
    "Wargear options" +
    ((u.options || []).length
      ? " · " + u.options.map((o) => RC.optionShort(o)).join(", ")
      : "");
  const optFill = async (i) => {
    const u = E.draft.units[i],
      box = u && $("#op-" + u.uid);
    if (!box) return;
    if (!E.optLists[u.datasheet_id]) {
      const d = await j("/api/datasheets/" + u.datasheet_id).catch(() => null);
      E.optLists[u.datasheet_id] = RC.optionList(d);
    }
    const list = E.optLists[u.datasheet_id];
    box.innerHTML = list.length
      ? list
          .map((t, k) => {
            const mx = RC.optionMax(t, u.models),
              cur = (u.options || []).find((o) => o.text === t);
            return `<div style="font-size:12px;margin:3px 0"><input type=number min=0 max=${mx} value="${cur ? Math.min(cur.n, mx) : 0}" style="width:56px" oninput="edOpt(${i},${k},this.value)"> ${esc(t)} <span class=dim>(up to ${mx})</span></div>`;
          })
          .join("")
      : "<span class=dim>This unit has no wargear options.</span>";
  };
  window.edOpts = (i, el) => {
    const u = E.draft.units[i];
    if (!u) return;
    if (el.open) {
      E.openOpts.add(u.uid);
      optFill(i);
    } else E.openOpts.delete(u.uid);
  };
  window.edOpt = (i, k, v) => {
    const u = E.draft.units[i],
      t = (E.optLists[u.datasheet_id] || [])[k];
    if (!t) return;
    const n = Math.max(0, Math.min(RC.optionMax(t, u.models), +v || 0));
    u.options = (u.options || []).filter((o) => o.text !== t);
    if (n > 0) u.options.push({ text: t, n });
    edPersist(E);
    edUpdateBar("list");
    const sum = $("#opsum-" + u.uid);
    if (sum) sum.textContent = optSummary(u);
  };
  window.edModels = (i, v) => {
    E.draft.units[i].models = Math.max(1, Math.min(500, +v || 1));
    edPersist(E);
    E.totals();
    // a smaller squad can take fewer options
    const u = E.draft.units[i];
    (u.options || []).forEach(
      (o) => (o.n = Math.min(o.n, RC.optionMax(o.text, u.models)))
    );
    u.options = (u.options || []).filter((o) => o.n > 0);
    if (E.openOpts.has(u.uid)) optFill(i);
    const sum = $("#opsum-" + u.uid);
    if (sum) sum.textContent = optSummary(u);
    edUpdateBar("list");
  };
  window.edEnh = (i, v) => {
    const u = E.draft.units[i],
      e = enhsAll().find((x) => x.id === v);
    u.enhancement_id = v;
    u.enhancement = e ? e.name : "";
    edPersist(E);
    E.render();
  };
  const enhsAll = () => b.detachments.flatMap((d) => d.enh);
  window.edDel = (i) => {
    const gone = E.draft.units[i].uid;
    E.draft.units.splice(i, 1);
    E.draft.units.forEach((u) => {
      if (u.attached_to === gone) u.attached_to = "";
    });
    edPersist(E);
    E.render();
  };
  window.edLabel = (i, v) => {
    E.draft.units[i].label = v.trim().slice(0, 40);
    edPersist(E);
    E.render();
  };
  window.edAttach = (i, v) => {
    E.draft.units[i].attached_to = v;
    edPersist(E);
    E.render();
  };
  window.edMove = (i, dir) => {
    const us = E.draft.units,
      top = us.map((u, k) => k).filter((k) => !us[k].attached_to),
      p = top.indexOf(i),
      j = top[p + dir];
    if (p < 0 || j == null) return;
    [us[i], us[j]] = [us[j], us[i]];
    edPersist(E);
    E.render();
  };
  // identical units get letters so they can be told apart (A, B, C…); existing names are kept
  const autoLabel = (ds) => {
    const same = E.draft.units.filter((u) => u.datasheet_id === ds);
    if (same.length < 2) return;
    same.forEach((u, n) => {
      if (!u.label) u.label = u.name + " " + String.fromCharCode(65 + n);
    });
  };
  window.edDup = (i) => {
    E.draft.units.splice(i + 1, 0, {
      ...E.draft.units[i],
      uid: newUid(),
      enhancement_id: "",
      enhancement: "",
      attached_to: "",
      label: "",
      options: (E.draft.units[i].options || []).map((o) => ({ ...o })),
    });
    autoLabel(E.draft.units[i].datasheet_id);
    edPersist(E);
    E.render();
  };
  window.edPick = () => {
    const box = $("#picks");
    if (!box) return;
    const ql = E.q.trim().toLowerCase();
    const owned = Object.fromEntries(
      ((col && col.body.owned) || []).map((o) => [o.datasheet_id, o.models])
    );
    const used = {};
    E.draft.units.forEach((u) => {
      used[u.datasheet_id] = (used[u.datasheet_id] || 0) + u.models;
    });
    let pool = b.datasheets;
    if (E.onlyOwned && col) pool = pool.filter((x) => owned[x.id]);
    if (ql) pool = pool.filter((x) => x.name.toLowerCase().includes(ql));
    const row = (x) => {
      const left = (owned[x.id] || 0) - (used[x.id] || 0);
      return `<div class=pickrow><a href="javascript:edAdd('${x.id}')">+ ${esc(x.name)}</a> <span class=dim>${x.tiers.length ? "" + x.tiers.map((t) => esc(RC.tierText(t)) + "pts").join(", ") : ""}${col ? (owned[x.id] ? ` · ${left} of ${owned[x.id]} models left` : " · not in your army") : ""}</span></div>`;
    };
    if (!pool.length) {
      box.innerHTML = "<span class=dim>No match.</span>";
      return;
    }
    // searching: a short flat list; not searching: every unit, grouped by role
    box.innerHTML = ql
      ? pool.slice(0, 40).map(row).join("")
      : groupByRole(pool, row);
  };
  window.edAdd = (ds) => {
    const x = byId[ds],
      tiers = x.tiers.filter((t) => t.n != null),
      owned =
        ((col && col.body.owned.find((o) => o.datasheet_id === ds)) || {})
          .models || 0;
    const used = E.draft.units
        .filter((u) => u.datasheet_id === ds)
        .reduce((a, u) => a + u.models, 0),
      left = owned - used;
    // default size: the biggest legal size that still fits what is owned, else the smallest size
    const fit = tiers.filter((t) => t.n <= left).map((t) => t.n),
      n = fit.length
        ? Math.max(...fit)
        : tiers.length
          ? Math.min(...tiers.map((t) => t.n))
          : 1;
    E.draft.units.push({
      uid: newUid(),
      datasheet_id: ds,
      name: x.name,
      models: n,
      enhancement_id: "",
      enhancement: "",
      note: "",
      label: "",
      attached_to: "",
    });
    autoLabel(ds);
    E.q = "";
    edPersist(E);
    E.render();
  };
  E.render();
}

// ---------------- Games: lists attached to a game, and upcoming games
async function gameListsHtml(gid, playedHint) {
  let lists = [],
    cols = [],
    games = [];
  try {
    [lists, cols, games] = await Promise.all([
      wlist("list"),
      wlist("collection"),
      wlist("game"),
    ]);
  } catch (e) {
    return "";
  }
  const played = playedHint || (await playedGames(games)).has(gid);
  const mine = lists.filter((l) => l.body.game === gid);
  const al = played ? await autoLock(mine, new Set([gid])) : null;
  if (al && al.locked) {
    const fresh = await wlist("list");
    mine.splice(0, mine.length, ...fresh.filter((l) => l.body.game === gid));
  }
  const rows = await Promise.all(
    mine.map(async (l) => {
      const b = await builderData(l.body.faction_id),
        r = RC.resolveList(l.body, b);
      return `<div class=card><a href="#/roster/${l.id}"><b>${esc(l.body.player)} · ${esc(l.body.name)}</b></a> <span class=dim>${esc(factions[l.body.faction_id])} · ${esc(l.body.detachment || "no detachment")} · ${r.units_count} units · <b>${r.points} pts</b> · ${r.locked ? "🔒 " + esc((r.version && r.version.label) || "locked") : "live prices"}</span>
      ${r.locked ? "" : `<a href="#/roster/${l.id}/edit" style="float:right">edit</a>`}</div>`;
    })
  );
  const unlocked = mine.filter((l) => !l.body.frozen).length;
  return `<h2>Rosters for this game</h2>${al ? autoLockNote(al) : ""}${played ? "<p class=dim>This game has been played, so its rosters are locked.</p>" : ""}${!played && unlocked && mine.length ? `<p class=dim><a href="javascript:lockGameLists('${escA(gid)}')">Lock all ${unlocked} roster${unlocked > 1 ? "s" : ""} now</a>, or wait: they lock themselves once the game date has passed.</p>` : ""}${rows.join("") || "<p class=dim>No rosters attached yet.</p>"}
   ${
     played
       ? ""
       : `<details class=fold><summary>+ Build a roster for this game</summary><div class=card style="max-width:520px">
    <label>Army <select id=gl_army onchange="gameListArmy('${escA(gid)}')">${cols.map((c) => `<option value="${escA(c.id)}">${esc(c.body.player)} · ${esc(c.body.name)}</option>`).join("")}</select></label>
    <div id=gl_form></div>${cols.length ? "" : "<p class=dim>Create an army on the Armies page first.</p>"}</div></details>`
   }`;
}
// ---------------- Rosters page: what each player brings to one game, grouped by game
async function rostersPage() {
  let lists, cols, games, ledger;
  try {
    [lists, cols, games, ledger] = await Promise.all([
      wlist("list"),
      wlist("collection"),
      wlist("game"),
      j("/api/games").catch(() => []),
    ]);
  } catch (e) {
    $("#main").innerHTML =
      `<h1>Rosters</h1><p class=dim>${e.message === "signed out" ? 'Your session has expired. <a href="/">Reload to sign in again.</a>' : "Could not load the rosters: " + esc(e.message)}</p>`;
    return;
  }
  const played = await playedGames(games),
    al = await autoLock(lists, played);
  if (al.locked) lists = await wlist("list");
  const info = {}; // game id -> {name, date, played}
  ledger.forEach((g) => {
    info[g.dir] = {
      name: g.scenario || g.dir,
      date: g.date || "",
      played: true,
    };
  });
  games.forEach((g) => {
    info[g.id] = {
      name: g.body.name || g.id,
      date: g.body.date || (info[g.id] || {}).date || "",
      played: played.has(g.id),
    };
  });
  const card = async (l) => {
    const b = await builderData(l.body.faction_id),
      r = RC.resolveList(l.body, b);
    return `<a class=rc href="#/roster/${escA(l.id)}" style="text-decoration:none"><div style="font-size:16px;font-weight:700;color:var(--acc)">${esc(l.body.player ? l.body.player + " · " : "")}${esc(l.body.name || "Roster")}</div>
      <div class=dim>${esc(factions[l.body.faction_id] || "")}${l.body.detachment ? " · " + esc(l.body.detachment) : ""}</div><div class=big>${r.points} pts</div>
      <div class=dim>${r.units_count} units · ${r.models} models · ${r.locked ? "🔒 " + esc(((r.version && r.version.label) || "locked").replace(/ · Wahapedia.*$/, "")) : "live"}</div></a>`;
  };
  const section = async (title, sub, ls) =>
    `<h2>${title}</h2>${sub ? `<div class=dim style="margin:-6px 0 8px">${sub}</div>` : ""}<div class=grid>${(await Promise.all(ls.map(card))).join("")}</div>`;
  const byGame = (id) =>
    lists
      .filter((l) => l.body.game === id)
      .sort((a, b) => (a.body.player || "").localeCompare(b.body.player || ""));
  const gids = Object.keys(info),
    up = gids
      .filter((g) => !info[g].played)
      .sort((a, b) => info[a].date.localeCompare(info[b].date)),
    pl = gids
      .filter((g) => info[g].played)
      .sort((a, b) => info[b].date.localeCompare(info[a].date));
  const gl = (id) => `<a href="#/games/${escA(id)}">${esc(info[id].name)}</a>`;
  let h = "";
  for (const id of up)
    h += await section("Upcoming · " + gl(id), esc(info[id].date), byGame(id));
  const loose = lists.filter((l) => !l.body.game || !info[l.body.game]);
  if (loose.length)
    h += await section(
      "Not assigned to a game",
      "Not locked until it is attached to a game that has been played.",
      loose
    );
  for (const id of pl)
    if (byGame(id).length)
      h += await section(
        "Played · " + gl(id),
        esc(info[id].date) + " · locked",
        byGame(id)
      );
  const mk = games.filter((g) => !played.has(g.id));
  $("#main").innerHTML =
    `<h1>Rosters</h1><p class=dim>A roster is what a player brings to one game, drawn from an <a href="#/">army</a>. Once the game has been played the roster locks: its points and stats stay as they were, with the edition and revision they were priced under.</p>
   ${autoLockNote(al)}
   <details class=fold><summary>+ New roster</summary><div class=card style="max-width:520px">
    <label>Game <select id=nr_game onchange="newRosterArmy()"><option value="">— not assigned yet —</option>${mk.map((g) => `<option value="${escA(g.id)}">${esc(g.body.name)}${g.body.date ? " (" + esc(g.body.date) + ")" : ""}</option>`).join("")}</select></label>
    <label>Army <select id=nr_army onchange="newRosterArmy()">${cols.map((c) => `<option value="${escA(c.id)}">${esc(c.body.player)} · ${esc(c.body.name)}</option>`).join("")}</select></label>
    <div id=nr_form></div>${cols.length ? "" : '<p class=dim>Create an army on the <a href="#/">Armies</a> page first.</p>'}</div></details>
   ${h || "<p class=dim>No rosters yet.</p>"}`;
  if (cols.length) newRosterArmy();
}
async function newRosterArmy() {
  const cid = $("#nr_army").value,
    gid = $("#nr_game").value;
  if (!cid) return;
  const [col, lists] = await Promise.all([
    wget("collection", cid),
    wlist("list"),
  ]);
  $("#nr_form").innerHTML = newListForm(
    cid,
    col.body,
    await builderData(col.body.faction_id),
    lists,
    gid
  );
}

async function gameListArmy(gid) {
  const cid = $("#gl_army").value;
  if (!cid) return;
  const [col, lists] = await Promise.all([
    wget("collection", cid),
    wlist("list"),
  ]);
  $("#gl_form").innerHTML = newListForm(
    cid,
    col.body,
    await builderData(col.body.faction_id),
    lists,
    gid
  );
}
async function fillGameLists(gid, sel, played) {
  const box = $(sel);
  if (!box) return;
  box.innerHTML = await gameListsHtml(gid, played);
  if ($("#gl_army")) gameListArmy(gid);
}

async function gamePlan(gid) {
  const rec = await wget("game", gid);
  if (!rec) {
    $("#main").innerHTML =
      '<p><a href="#/games">← Games</a></p><h1>Game</h1><p class=dim>Not found, or your session has expired.</p>';
    return;
  }
  const E = (EDS.game = edOpen("game", gid, rec, null));
  E.render = () => {
    const d = E.draft;
    $("#main").innerHTML =
      `<p><a href="#/games">← Games</a></p><h1>${esc(d.name || "Game")}</h1><div class=dim>${esc(d.date)} · upcoming game</div>
    ${edBanner(E, "game")}${edBar(E, "#/games", "Delete game")}
    <div class=row><label>Name <input value="${escA(d.name)}" onchange="EDS.game.draft.name=this.value;edPersist(EDS.game);EDS.game.render()"></label>
     <label>Date <input type=date value="${escA(d.date)}" onchange="EDS.game.draft.date=this.value;edPersist(EDS.game);edUpdateBar('game')"></label></div>
    <label>Scenario / notes <input value="${escA(d.scenario)}" onchange="EDS.game.draft.scenario=this.value;edPersist(EDS.game);edUpdateBar('game')"></label>
    <div id=gl></div>`;
    fillGameLists(gid, "#gl");
  };
  E.render();
}
async function newGame() {
  const name = ($("#ng_name").value || "").trim();
  if (!name) {
    $("#ng_msg").textContent = "Give the game a name.";
    return;
  }
  const id = newId(name),
    r = await W("PUT", "/w/game/" + id, {
      version: 0,
      body: { name, date: $("#ng_date").value || "", scenario: "", note: "" },
    });
  if (r.status === 200) location.hash = "#/games/" + id;
  else
    $("#ng_msg").textContent =
      r.status === 401
        ? "Session expired: reload the page to sign in."
        : (r.data && r.data.error) || "failed";
}
async function upcomingHtml(played) {
  let gs = [];
  try {
    gs = await wlist("game");
  } catch (e) {
    return "";
  }
  gs = gs.filter((g) => !played.has(g.id));
  return `<h2>Upcoming</h2>${gs.length ? `<div class=grid>${gs.map((g) => `<a class=rc href="#/games/${escA(g.id)}"><div class=dim>${esc(g.body.date)}</div><div><b>${esc(g.body.name)}</b></div></a>`).join("")}</div>` : "<p class=dim>No upcoming games.</p>"}
   <details class=fold><summary>+ New game</summary><div class=card style="max-width:520px"><label>Name <input id=ng_name placeholder="Three-way, Jan 9"></label><label>Date <input id=ng_date type=date></label>
   <button class=primary onclick="newGame()">Create game</button> <span id=ng_msg class=dim></span></div></details>`;
}
