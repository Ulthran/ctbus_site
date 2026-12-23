// Static-site data layer: answers the same /api/... calls the UI makes, from JSON files under data/.
// Loaded only by the built static site (build_static.py injects it); the local FastAPI server doesn't use it.
(() => {
  const cache = {};
  const get = (p, fallback) =>
    cache[p] ||
    (cache[p] = fetch(
      "data/" + p,
      p.startsWith("games") ? { cache: "no-store" } : undefined
    )
      .then((r) => {
        if (!r.ok) throw new Error(p + " " + r.status);
        return r.json();
      })
      .catch((e) => {
        if (fallback !== undefined) return fallback;
        throw e;
      }));
  const has = (v, q) =>
    (v || "").toLowerCase().includes((q || "").toLowerCase());
  const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  window.SHIM = async (url) => {
    const [path, qs] = url.split("?"),
      q = Object.fromEntries(new URLSearchParams(qs || "")),
      seg = path.replace(/^\/api\//, "").split("/");
    const [a, b, c] = seg;
    if (a == "meta") return get("meta.json");
    if (a == "glossary")
      return get("glossary.json", { rules: {}, keyword_usage: {} });
    if (a == "factions" && b && c == "detachments")
      return (await get("detachments.json"))
        .filter((d) => d.faction_id == b)
        .map((d) => ({ id: d.id, name: d.name }))
        .sort(byName);
    if (a == "factions") return get("factions.json");
    if (a == "datasheets" && b) return get("datasheets/" + b + ".json");
    if (a == "datasheets")
      return (await get("datasheets.json"))
        .filter(
          (d) =>
            has(d.name, q.q) &&
            (!q.faction || d.faction_id == q.faction) &&
            (!q.role || d.role == q.role)
        )
        .slice(0, 200);
    if (a == "detachments" && b) return get("detachments/" + b + ".json");
    if (a == "detachments")
      return (await get("detachments.json"))
        .filter(
          (d) => has(d.name, q.q) && (!q.faction || d.faction_id == q.faction)
        )
        .slice(0, 200);
    const strats = () => get("stratagems.json");
    if (a == "stratagems" && b) {
      const s = (await strats()).find((x) => x.id == b);
      if (!s) throw new Error("no such stratagem");
      return s;
    }
    if (a == "stratagems")
      return (await strats())
        .filter(
          (s) =>
            (has(s.name, q.q) || has(s.description, q.q)) &&
            (!q.faction || s.faction_id == q.faction) &&
            (!q.detachment || has(s.detachment, q.detachment)) &&
            (!q.phase || has(s.phase, q.phase))
        )
        .sort(byName)
        .slice(0, 200);
    if (a == "rules-meta") return get("rules-meta.json");
    if (a == "search-index") return get("search-index.json");
    if (a == "rules" && b) {
      const r = (await get("rules.json")).find((x) => x.id == b);
      if (!r) throw new Error("no such rule");
      return r;
    }
    if (a == "rules") {
      const ql = (q.q || "").toLowerCase();
      return (await get("rules.json"))
        .filter(
          (r) =>
            (!q.kind || r.kind == q.kind) &&
            (!q.faction || r.scope.faction == q.faction) &&
            (!ql ||
              r.title.toLowerCase().includes(ql) ||
              r.html.toLowerCase().includes(ql))
        )
        .map((r) => {
          if (q.full) return r;
          // eslint-disable-next-line no-unused-vars -- dropping `html` on purpose
          const { html, ...o } = r;
          return o;
        });
    }
    if (a == "builder" && b)
      return get("builder/" + encodeURIComponent(b) + ".json");
    if (a == "stratagems-for") {
      const det = q.detachment_id || "";
      let rows = (await strats())
        .filter(
          (s) =>
            (s.faction_id == "" &&
              s.detachment_id == "" &&
              (s.type || "").startsWith("Core")) ||
            (det && s.detachment_id == det)
        )
        .map((s) => ({
          ...s,
          scope:
            s.detachment_id == "" && s.faction_id == "" ? "core" : "detachment",
        }));
      if (q.phase)
        rows = rows.filter(
          (s) => has(s.phase, q.phase) || s.phase == "Any phase"
        );
      if (q.turn)
        rows = rows.filter((s) => has(s.turn, q.turn) || has(s.turn, "either"));
      return rows.sort(
        (x, y) =>
          (x.scope != "detachment") - (y.scope != "detachment") || byName(x, y)
      );
    }
    if (a == "rosters" && b && c == "stratagems") {
      const r = await get("rosters/" + b + ".json"),
        det = q.detachment_id || r.detachment_id || "";
      let rows = (await strats())
        .filter(
          (s) =>
            (s.faction_id == "" &&
              s.detachment_id == "" &&
              (s.type || "").startsWith("Core")) ||
            s.detachment_id == det
        )
        .map((s) => ({
          ...s,
          scope:
            s.detachment_id == "" && s.faction_id == "" ? "core" : "detachment",
        }));
      if (q.phase)
        rows = rows.filter(
          (s) => has(s.phase, q.phase) || s.phase == "Any phase"
        );
      if (q.turn)
        rows = rows.filter((s) => has(s.turn, q.turn) || has(s.turn, "either"));
      return rows.sort(
        (x, y) =>
          (x.scope != "detachment") - (y.scope != "detachment") || byName(x, y)
      );
    }
    if (a == "rosters" && b) return get("rosters/" + b + ".json");
    if (a == "rosters") return get("rosters.json", []);
    if (a == "games" && b) return get("games/" + b + ".json");
    if (a == "games") return get("games.json", []);
    throw new Error("unsupported " + url);
  };
})();
