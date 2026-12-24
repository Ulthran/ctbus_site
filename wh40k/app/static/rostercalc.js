// Pure roster maths shared by the browser UI and the node parity test. No DOM access here.
(function (root) {
  // Price of one tier for the `copy`th unit of its datasheet in an army (Munitorum Field Manual: later copies can cost more).
  function tierCost(t, copy) {
    let c = t.cost;
    for (const [from, cost] of t.later || []) if (copy >= from) c = cost;
    return c;
  }
  const tierText = (t) =>
    t.label +
    " " +
    t.cost +
    (t.later && t.later.length
      ? " (" + t.later.map((l) => l[0] + "+: " + l[1]).join(", ") + ")"
      : "");
  // Points for `models` models of one datasheet: exact tier, else pro-rate the closest tier (flagged approx).
  function unitCost(ds, models, copy) {
    copy = copy || 1;
    const tiers = ((ds && ds.tiers) || []).filter((t) => t.n != null);
    for (const t of tiers)
      if (t.n === models) return { pts: tierCost(t, copy), approx: false };
    if (!tiers.length) return { pts: 0, approx: true };
    let best = tiers[0];
    for (const t of tiers)
      if (Math.abs(t.n - models) < Math.abs(best.n - models)) best = t;
    return {
      pts: Math.round((tierCost(best, copy) / best.n) * models),
      approx: true,
    };
  }
  // Which copy (1st, 2nd, ...) of its datasheet each list unit is. Bigger units take the earlier copies, so reordering never changes the total.
  function copyIndex(units) {
    const out = {},
      by = {};
    units.forEach((u, i) => {
      (by[u.datasheet_id] = by[u.datasheet_id] || []).push(i);
    });
    for (const idx of Object.values(by))
      idx
        .slice()
        .sort((a, b) => units[b].models - units[a].models || a - b)
        .forEach((i, k) => {
          out[i] = k + 1;
        });
    return out;
  }
  const num = (v) => {
    const m = /\d+/.exec(v || "");
    return m ? +m[0] : 0;
  };

  // Resolve a stored list against builder data (one faction file) into display rows + totals.
  function resolveList(list, builder) {
    if (list.frozen) return resolveFrozen(list);
    const byId = Object.fromEntries(builder.datasheets.map((d) => [d.id, d]));
    // Enhancements are looked up across the whole faction, so a list that carries one from another detachment still prices
    // correctly; it is flagged below as not legal in the chosen detachment.
    const enhById = {};
    for (const d of builder.detachments)
      for (const e of d.enh)
        enhById[e.id] = { ...e, det: d.id, detName: d.name };
    const flags = [];
    const cidx = copyIndex(list.units);
    const units = list.units
      .map((u, i) => {
        const ds = byId[u.datasheet_id];
        if (!ds) {
          flags.push("datasheet not found: " + u.name);
          return null;
        }
        const c = unitCost(ds, u.models, cidx[i]),
          enh = u.enhancement_id ? enhById[u.enhancement_id] : null;
        if (u.enhancement_id && !enh)
          flags.push(`${u.name}: unknown enhancement "${u.enhancement}"`);
        else if (enh && enh.det !== list.detachment_id)
          flags.push(
            `${u.name}: ${enh.name} belongs to ${enh.detName}, not ${list.detachment || "the chosen detachment"}`
          );
        return {
          uid: u.uid,
          label: u.label || "",
          options: (u.options || []).filter((o) => o.n > 0),
          attached_to: u.attached_to || "",
          joins: !!(ds.joins && ds.joins.length),
          datasheet_id: ds.id,
          name: ds.name,
          role: ds.role,
          models: u.models,
          copies: 1,
          note: u.note,
          points_each: c.pts + (enh ? enh.cost : 0),
          points: c.pts + (enh ? enh.cost : 0),
          approx: c.approx,
          enhancement: enh ? enh.name : u.enhancement || "",
          enhancement_points: enh ? enh.cost : 0,
          profile: {
            M: ds.M,
            T: ds.T,
            Sv: ds.Sv,
            inv_sv: ds.inv_sv,
            W: ds.W,
            OC: ds.OC,
          },
          keywords: ds.kw,
          wounds_total: num(ds.W) * u.models,
        };
      })
      .filter(Boolean);
    const sum = (f) => units.reduce((a, u) => a + f(u), 0),
      by_role = {};
    for (const u of units) by_role[u.role] = (by_role[u.role] || 0) + u.points;
    return {
      units,
      flags,
      points: sum((u) => u.points),
      models: sum((u) => u.models),
      units_count: units.length,
      wounds: sum((u) => u.wounds_total),
      approx_points: sum((u) => (u.approx ? u.points : 0)),
      by_role,
    };
  }

  const enhUpgrades = (b) => {
    const m = {};
    for (const d of b.detachments)
      for (const e of d.enh) if (e.upgrade) m[e.id] = true;
    return m;
  };

  const WEAPON_KEYS = [
      "type",
      "name",
      "range",
      "dice",
      "A",
      "BS_WS",
      "S",
      "AP",
      "D",
      "description",
    ],
    ABILITY_KEYS = ["type", "name", "parameter", "model", "description"];
  const zip = (keys, row) =>
    Object.fromEntries(keys.map((k, i) => [k, row[i] || ""]));
  // A locked list: every number comes from the snapshot taken at lock time, never from current data.
  function resolveFrozen(list) {
    const f = list.frozen,
      flags = [];
    const units = list.units
      .map((u) => {
        const z = f.units[u.uid];
        if (!z) {
          flags.push("no locked data for " + u.name);
          return null;
        }
        return {
          uid: u.uid,
          label: u.label || "",
          options: (u.options || []).filter((o) => o.n > 0),
          attached_to: u.attached_to || "",
          joins: false,
          datasheet_id: u.datasheet_id,
          name: z.datasheet_name || u.name,
          role: z.role,
          models: u.models,
          copies: 1,
          note: u.note,
          points_each: z.points,
          points: z.points,
          approx: !!z.approx,
          enhancement: u.enhancement || "",
          enhancement_points: z.enh_points,
          enhancement_text: z.enh_text || null,
          profile: {
            M: z.profile.M,
            T: z.profile.T,
            Sv: z.profile.Sv,
            inv_sv: z.profile.inv_sv,
            inv_sv_descr: z.profile.inv_sv_descr,
            W: z.profile.W,
            Ld: z.profile.Ld,
            OC: z.profile.OC,
          },
          keywords: z.kw,
          weapons: z.weapons.map((w) => zip(WEAPON_KEYS, w)),
          abilities: z.abilities.map((a) => zip(ABILITY_KEYS, a)),
          wounds_total: num(z.profile.W) * u.models,
        };
      })
      .filter(Boolean);
    const sum = (fn) => units.reduce((a, u) => a + fn(u), 0),
      by_role = {};
    for (const u of units) by_role[u.role] = (by_role[u.role] || 0) + u.points;
    return {
      units,
      flags,
      locked: true,
      version: f.version,
      locked_at: f.locked_at,
      points: sum((u) => u.points),
      models: sum((u) => u.models),
      units_count: units.length,
      wounds: sum((u) => u.wounds_total),
      approx_points: sum((u) => (u.approx ? u.points : 0)),
      by_role,
    };
  }

  // Snapshot a list's points and stats. `details` maps datasheet_id -> the /api/datasheets/<id> record (weapons, abilities, Ld).
  function freezeList(list, builder, details, version) {
    const live = resolveList({ ...list, frozen: undefined }, builder),
      z = {};
    const lost = list.units
      .filter((u) => !live.units.some((x) => x.uid === u.uid))
      .map((u) => u.name);
    if (lost.length)
      throw new Error(
        `Can't lock: ${[...new Set(lost)].join(", ")} ${lost.length > 1 ? "are" : "is"} not in the current data. Replace or remove ${lost.length > 1 ? "them" : "it"} first.`
      );
    live.units.forEach((u) => {
      const d = details[u.datasheet_id] || {},
        m = (d.models || [])[0] || {};
      z[u.uid] = {
        points: u.points,
        enh_points: u.enhancement_points || 0,
        approx: !!u.approx,
        datasheet_name: u.name,
        role: u.role || "",
        profile: {
          M: u.profile.M || "",
          T: u.profile.T || "",
          Sv: u.profile.Sv || "",
          inv_sv: u.profile.inv_sv || "",
          inv_sv_descr: m.inv_sv_descr || "",
          W: u.profile.W || "",
          Ld: m.Ld || "",
          OC: u.profile.OC || "",
        },
        kw: (d.keywords || []).map((k) => k.keyword).filter(Boolean).length
          ? (d.keywords || []).map((k) => k.keyword).filter(Boolean)
          : u.keywords || [],
        enh_text: u.enhancement
          ? ((d.enhancements || []).find((e) => e.name === u.enhancement) || {})
              .description || ""
          : "",
        weapons: (d.weapons || []).map((w) =>
          WEAPON_KEYS.map((k) => String(w[k] == null ? "" : w[k]))
        ),
        abilities: (d.abilities || [])
          .filter((a) => a.description || a.name)
          .map((a) =>
            ABILITY_KEYS.map((k) =>
              k === "description" && /^(?:Core|Faction)$/.test(a.type)
                ? ""
                : String(a[k] == null ? "" : a[k])
            )
          ),
      }; // core and faction ability text is long and lives in the rules library
    });
    return {
      version,
      locked_at: new Date().toISOString(),
      total: live.points,
      units: z,
    };
  }

  // Warnings for a list against its collection: more models of a datasheet than owned, and Epic Hero duplicates.
  function ownedWarnings(list, collection, builder) {
    const warns = [];
    const have = {};
    ((collection && collection.owned) || []).forEach((o) => {
      have[o.datasheet_id] = o.models;
    });
    const used = {};
    list.units.forEach((u) => {
      used[u.datasheet_id] = (used[u.datasheet_id] || 0) + u.models;
    });
    const byId = Object.fromEntries(builder.datasheets.map((d) => [d.id, d]));
    for (const [id, n] of Object.entries(used)) {
      const name = byId[id] ? byId[id].name : id,
        owned = have[id] || 0;
      if (collection && n > owned)
        warns.push(`${name}: using ${n} models, collection has ${owned}`);
      const ds = byId[id],
        epic = ds && (ds.kw || []).some((k) => k.toLowerCase() === "epic hero");
      if (epic && list.units.filter((u) => u.datasheet_id === id).length > 1)
        warns.push(`${name} is an Epic Hero: only one allowed`);
    }
    const up = enhUpgrades(builder),
      seen = {};
    list.units.forEach((u) => {
      if (u.enhancement_id)
        seen[u.enhancement_id] = (seen[u.enhancement_id] || 0) + 1;
    });
    for (const [id, n] of Object.entries(seen)) {
      if (up[id] && n > 3)
        warns.push(`The same Upgrade is used on ${n} units (up to 3 allowed)`);
      else if (!up[id] && n > 1)
        warns.push(
          "The same enhancement is used on " + n + " units (only one of each)"
        );
    }
    // 11th edition: the 2nd and 3rd copy of the same Upgrade do not count towards the enhancement limit (Strike Force 4, Incursion 2).
    const counted = Object.entries(seen).reduce(
        (a, [id, n]) => a + (up[id] ? 1 : n),
        0
      ),
      lim = list.points_limit && list.points_limit <= 1000 ? 2 : 4;
    if (counted > lim)
      warns.push(
        `${counted} enhancements counted; the limit is ${lim} (${lim === 2 ? "Incursion" : "Strike Force"})`
      );
    return warns;
  }

  // Display order: each unattached unit in list order, followed by the units attached to it. Returns indexes into list.units.
  function groupOrder(list) {
    const us = list.units,
      uids = new Set(us.map((u) => u.uid)),
      out = [];
    const kids = (i) =>
      us.map((k, j) => j).filter((j) => us[j].attached_to === us[i].uid);
    us.forEach((u, i) => {
      if (!u.attached_to || !uids.has(u.attached_to)) {
        out.push(i);
        kids(i).forEach((j) => out.push(j));
      }
    });
    return out;
  }
  // Units a given unit may be attached to: leaders by their Leader list, joiners (Cryptothralls) by who leads the host.
  function attachHosts(list, u, builder) {
    const byId = Object.fromEntries(builder.datasheets.map((d) => [d.id, d])),
      ds = byId[u.datasheet_id],
      us = list.units;
    if (!ds) return [];
    const kw = (x) =>
      ((byId[x.datasheet_id] && byId[x.datasheet_id].kw) || []).map((k) =>
        k.toLowerCase()
      );
    if (ds.joins && ds.joins.length)
      return us.filter(
        (h) =>
          h.uid !== u.uid &&
          !h.attached_to &&
          (h.uid === u.attached_to ||
            (us.some(
              (l) =>
                l.attached_to === h.uid &&
                !((byId[l.datasheet_id] || {}).joins || []).length &&
                ds.joins.every((t) => kw(l).includes(t))
            ) &&
              !us.some(
                (j) =>
                  j.uid !== u.uid &&
                  j.attached_to === h.uid &&
                  ((byId[j.datasheet_id] || {}).joins || []).length
              )))
      );
    if (ds.leads && ds.leads.length)
      return us.filter(
        (h) =>
          h.uid !== u.uid &&
          (ds.leads.includes(h.datasheet_id) || h.uid === u.attached_to)
      );
    return [];
  }
  // Wargear options come from the datasheet as free text. Work out the most models that can take one:
  // "For every 5 models ..." -> floor(models/5); "Any number of models ..." -> all; "1 model" / "The X Champion's ..." -> 1.
  const optionMax = (text, models) => {
    const t = String(text || "").replace(/<[^>]+>/g, "");
    const ev = /for every (\d+) models/i.exec(t);
    if (ev) return Math.floor(models / +ev[1]);
    if (/any number of/i.test(t)) return models;
    const up = /^\s*up to (\d+)/i.exec(t);
    if (up) return Math.min(+up[1], models);
    if (
      /^\s*(?:1|one) /i.test(t) ||
      /^\s*the .{0,40}['’]s /i.test(t) ||
      /^\s*this model/i.test(t)
    )
      return Math.min(1, models);
    return models;
  };
  // the datasheet's option lines without the duplicates Wahapedia repeats on some sheets
  const optionList = (ds) => {
    const seen = new Set();
    return ((ds && ds.options) || [])
      .map((o) =>
        String(o.description || "")
          .replace(/<li[^>]*>/gi, " ")
          .replace(/<\/li>/gi, ";")
          .replace(/<[^>]+>/g, "")
          .replace(/\s+/g, " ")
          .replace(/;\s*$/, "")
          .trim()
      )
      .filter((t) => t && !seen.has(t) && seen.add(t));
  };
  // short form of a chosen option for the roster view: "2× plasma pistol"
  const optionShort = (o) => {
    const m = /^.*(?:replaced with|equipped with)\s+(.+?)\.?\s*$/i.exec(o.text);
    return `${o.n}× ${m ? m[1].replace(/^\d+\s+/, "") : o.text}`;
  };
  const unitLabel = (u) => (u.label ? `${u.label} (${u.name})` : u.name);

  // Attachment legality (Leader ability) plus naming and enhancement checks. Rules text is on the datasheets; this covers
  // the structural rules a list builder can check: who may lead whom, one leader per unit, no chains, enhancements on characters.
  function legalityWarnings(list, builder) {
    const warns = [],
      up = enhUpgrades(builder),
      byId = Object.fromEntries(builder.datasheets.map((d) => [d.id, d])),
      us = list.units,
      byUid = Object.fromEntries(us.map((u) => [u.uid, u]));
    const kw = (ds) => ((ds && ds.kw) || []).map((k) => k.toLowerCase());
    const per = {},
      joiners = {};
    const hasLeaderWith = (host, toks) =>
      us.some(
        (l) =>
          l.attached_to === host.uid &&
          !((byId[l.datasheet_id] && byId[l.datasheet_id].joins) || [])
            .length &&
          toks.every((t) => kw(byId[l.datasheet_id]).includes(t))
      );
    for (const u of us) {
      const ds = byId[u.datasheet_id];
      if (u.attached_to) {
        const host = byUid[u.attached_to];
        if (!host) continue;
        if (host.attached_to)
          warns.push(
            `${unitLabel(host)} is itself attached to another unit, so ${unitLabel(u)} cannot attach to it`
          );
        if (ds && ds.joins && ds.joins.length) {
          // e.g. Cryptothralls: may join a unit already led by a Cryptek Infantry model
          if (!hasLeaderWith(host, ds.joins))
            warns.push(
              `${unitLabel(u)} can only join a unit led by a ${ds.joins.join(" ")} model`
            );
          (joiners[host.uid] = joiners[host.uid] || []).push(u);
        } else {
          if (!(ds && ds.leads && ds.leads.includes(host.datasheet_id)))
            warns.push(
              `${unitLabel(u)} cannot lead ${unitLabel(host)} (not in its Leader list)`
            );
          (per[host.uid] = per[host.uid] || []).push(u);
        }
      }
      if (u.enhancement_id) {
        const k = kw(ds),
          isUp = !!up[u.enhancement_id];
        if (!k.includes("character") && !isUp)
          warns.push(
            `${unitLabel(u)} carries an enhancement but is not a Character (only Upgrades can go on other units)`
          );
        if (k.includes("epic hero"))
          warns.push(
            `${unitLabel(u)} is an Epic Hero and cannot take an enhancement`
          );
      }
      if (ds && ds.support && !u.attached_to)
        warns.push(
          `${unitLabel(u)} is a Support unit and must be attached to a unit it can join`
        );
    }
    for (const [uid, ls] of Object.entries(per)) {
      const host = byUid[uid];
      if (ls.length > 1)
        warns.push(
          `${unitLabel(host)} has ${ls.length} leaders attached. Only a few datasheets allow two (check the Leader text)`
        );
      const seen = {};
      ls.forEach((l) => {
        seen[l.datasheet_id] = (seen[l.datasheet_id] || 0) + 1;
      });
      if (Object.values(seen).some((n) => n > 1))
        warns.push(`${unitLabel(host)} has two of the same leader attached`);
    }
    for (const [uid, js] of Object.entries(joiners))
      if (js.length > 1)
        warns.push(
          `${unitLabel(byUid[uid])} has ${js.length} joined units; only one is allowed`
        );
    // No unit, attached units included, can have more than one enhancement.
    for (const h of us.filter((x) => !x.attached_to || !byUid[x.attached_to])) {
      const grp = [h, ...us.filter((x) => x.attached_to === h.uid)],
        n = grp.filter((x) => x.enhancement_id).length;
      if (n > 1)
        warns.push(
          `${unitLabel(h)} (with its attached units) has ${n} enhancements; an attached unit can only have one`
        );
    }
    // Unit limit by datasheet name: 3 (Strike Force) or 2 (Incursion), doubled for Battleline and Dedicated Transport, 1 for Epic Heroes.
    const lim = list.points_limit && list.points_limit <= 1000 ? 2 : 3,
      cnt = {};
    us.forEach((u) => {
      cnt[u.datasheet_id] = (cnt[u.datasheet_id] || 0) + 1;
    });
    for (const [id, n] of Object.entries(cnt)) {
      const k = kw(byId[id]),
        cap = k.includes("epic hero")
          ? 1
          : k.includes("battleline") || k.includes("dedicated transport")
            ? lim * 2
            : lim;
      if (n > cap)
        warns.push(
          `${n} × ${(byId[id] || {}).name || id}: the limit is ${cap} per army`
        );
    }
    const dup = {};
    us.forEach((u) => {
      (dup[u.datasheet_id] = dup[u.datasheet_id] || []).push(u);
    });
    for (const g of Object.values(dup))
      if (g.length > 1) {
        if (g.some((u) => !u.label))
          warns.push(
            `Name your identical units: ${g.length} × ${g[0].name} (e.g. "${g[0].name} A", "${g[0].name} B")`
          );
        else if (new Set(g.map((u) => u.label.toLowerCase())).size < g.length)
          warns.push(`Two ${g[0].name} units share the same name`);
      }
    return warns;
  }

  const api = {
    freezeList,
    resolveFrozen,
    tierCost,
    tierText,
    copyIndex,
    unitCost,
    resolveList,
    ownedWarnings,
    groupOrder,
    legalityWarnings,
    attachHosts,
    unitLabel,
    optionMax,
    optionShort,
    optionList,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RC = api;
})(typeof window !== "undefined" ? window : globalThis);
