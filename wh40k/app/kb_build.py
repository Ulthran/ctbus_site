#!/usr/bin/env python3
"""Build the rules knowledge base: wahapedia-data/rules/rules.jsonl (one record per rule unit).

Sources (all untrusted HTML/CSV, sanitized to a tag whitelist here):
  core      wahapedia-data/core-raw/core.html            -> kind core / hint
  army      wahapedia-data/factions-raw/<slug>.html      -> kind army   (faction Army Rules)
  detachment  wahapedia.db detachment_abilities          -> kind detachment
Run: python3 -I kb_build.py [--no-assert]. Prints a diff against the previous build and fails loudly
(without replacing rules.jsonl) if sanity checks fail. Also writes army_rules.json for api.py.
"""
import csv, hashlib, html as H, json, re, sqlite3, sys
from html.parser import HTMLParser
from pathlib import Path
import paths

D = paths.DATA
OUT = D / "rules"
ALLOWED = {"b", "i", "em", "strong", "ul", "ol", "li", "p", "br", "table", "thead", "tbody", "tr", "td", "th", "sup", "sub"}
BLOCK = {"ul", "ol", "li", "p", "table", "tr", "td", "th", "thead", "tbody"}
SKIP_TEXT = {"script", "style", "svg"}


def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


class Clean(HTMLParser):
    """Whitelist sanitizer: no attributes (except internal-rule links), balanced tags, no scripts/images."""
    VOID = {"br", "img", "hr", "meta", "link", "input", "wbr"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.out, self.stack, self.refs, self.alink = [], [], [], []
        self.skip = 0   # >0 while inside a dropped element (script/style/tooltip templates/fluff); counts nesting

    def handle_starttag(self, tag, attrs):
        a = dict(attrs); cls = a.get("class") or ""
        if self.skip:
            if tag not in self.VOID: self.skip += 1
            return
        if tag in SKIP_TEXT or "tooltip_templates" in cls or "ShowFluff" in cls:
            self.skip = 1; return
        if tag == "br": self.out.append("<br>"); return
        if tag == "div": return
        if tag == "a":
            m = re.match(r"^(?:https?://wahapedia\.ru)?(?:/wh40k10ed/the-rules/core-rules/)?#([^#]+)$", a.get("href") or "")
            if m:
                self.refs.append(m.group(1)); self.out.append(f'<a data-rule="{H.escape(m.group(1), quote=True)}">')
            self.alink.append(bool(m)); return
        if tag == "span":
            if "kwb" in cls: self.out.append("<b>"); self.stack.append("#b")
            else: self.stack.append("#span")
            return
        if tag in ALLOWED: self.out.append(f"<{tag}>"); self.stack.append(tag)

    def handle_startendtag(self, tag, attrs):
        if tag == "br" and not self.skip: self.out.append("<br>")

    def handle_endtag(self, tag):
        if self.skip:
            if tag not in self.VOID: self.skip -= 1
            return
        if tag == "div": self.out.append("<br>"); return
        if tag == "a":
            if self.alink and self.alink.pop(): self.out.append("</a>")
            return
        if tag == "span":
            if self.stack and self.stack[-1] in ("#b", "#span"):
                if self.stack.pop() == "#b": self.out.append("</b>")
            return
        if tag in ALLOWED and tag in self.stack:
            while self.stack:
                t = self.stack.pop()
                if t.startswith("#"):
                    if t == "#b": self.out.append("</b>")
                    continue
                self.out.append(f"</{t}>")
                if t == tag: break

    def handle_data(self, data):
        if not self.skip: self.out.append(H.escape(data, quote=False))

    def result(self):
        while self.stack:
            t = self.stack.pop()
            if t == "#b": self.out.append("</b>")
            elif not t.startswith("#"): self.out.append(f"</{t}>")
        s = "".join(self.out)
        s = re.sub(r"(?:\s*<br>\s*){3,}", "<br><br>", s)
        s = re.sub(r"(<(?:ul|ol|table|tr|li|p)>)\s*(?:<br>\s*)+", r"\1", s)
        s = re.sub(r"(?:\s*<br>)+\s*(</(?:ul|ol|table|tr|li|p)>)", r"\1", s)
        s = re.sub(r"^(?:\s*<br>)+|(?:<br>\s*)+$", "", s.strip())
        return s.strip()


def clean(fragment):
    c = Clean(); c.feed(fragment); c.close()
    return c.result(), sorted(set(c.refs))


def to_text(h):
    t = re.sub(r"<br>|</p>|</li>|</tr>", "\n", h)
    t = H.unescape(re.sub(r"<[^>]+>", "", t))
    return re.sub(r"[ \t]+", " ", re.sub(r"\n\s*\n+", "\n", t)).strip()


def sha(*parts):
    return hashlib.sha256("\u0001".join(parts).encode()).hexdigest()[:12]


def head_text(h):
    t = H.unescape(re.sub(r"<[^>]+>", " ", re.sub(r"<img[^>]*>", "", h)))
    return re.sub(r"\s+", " ", t).strip()


HEAD = re.compile(r'(?:<a name="([^"]+)"></a>\s*(?:<div[^>]*>\s*)?)?<(h[234])\b[^>]*>(.*?)</\2>', re.S | re.I)


def books(html):
    out = []
    for m in re.finditer(r'<tr class="[^"]*"><td[^>]*><span class="book_wide">(.*?)</span></td>(.*?)</tr>', html, re.S):
        cells = [head_text(c) for c in re.findall(r"<td[^>]*>(.*?)</td>", m.group(2), re.S)]
        link = re.search(r'href="([^"]+)"', m.group(2))
        if len(cells) >= 4:
            out.append({"doc": head_text(m.group(1)), "kind": cells[0], "version": cells[2], "date": cells[3], "url": link.group(1) if link else ""})
    return out


NUM = re.compile(r"^\d\d(?:\.\d\d)*\s*[-.]*\s*")
ANCHOR = re.compile(r'<div id="(\d\d(?:\.\d\d)*)" class="anchor[^"]*"><h([1-4])[^>]*>(.*?)</h\2>.*?</button></div>', re.S)


def mfm_books(src, log):
    """Version and date of the Munitorum Field Manual / core rules release, from the page header and the update log."""
    v = re.search(r">v(\d+\.\d+)<", src)
    d = re.search(r"v" + re.escape(v.group(1) if v else "x") + r"\s*-\s*([A-Z][a-z]+ \d+, \d{4})", head_text(log)) if log else None
    return [{"doc": "Core Rules and Munitorum Field Manual", "kind": "Warhammer Community", "version": v.group(1) if v else "", "date": d.group(1) if d else "",
             "url": "https://40k-rules.warhammer-community.com/en/core-rules"}]


def core_records(man):
    """Core rules from Games Workshop's own rules site (40k-rules.warhammer-community.com), numbered like the rulebook (12.08, 12.08.02, ...)."""
    src = (D / "core-raw" / "core.html").read_text(encoding="utf-8", errors="ignore")
    logp = D / "core-raw" / "update-log.html"
    bks = mfm_books(src, logp.read_text(encoding="utf-8", errors="ignore") if logp.exists() else "")
    meta = {"site": "warhammer-community", "url": man.get("core", {}).get("url", ""), "fetched": man.get("core", {}).get("fetched", ""),
            "page_sha256": man.get("core", {}).get("sha256", ""), "books": bks}
    ms = list(ANCHOR.finditer(src))
    titles = {m.group(1): re.sub(r"\s+", " ", head_text(re.sub(r"<!--.*?-->", "", m.group(3)))) for m in ms}
    recs = []
    for i, m in enumerate(ms):
        num = m.group(1)
        heading = titles[num]
        title = NUM.sub("", heading).strip() or heading
        end = ms[i + 1].start() if i + 1 < len(ms) else len(src)
        body_html, _ = clean(src[m.end():end])
        if not to_text(body_html): continue
        parts = num.split(".")
        path = [f"{'.'.join(parts[:k])} {NUM.sub('', titles['.'.join(parts[:k])])}".strip() for k in range(1, len(parts)) if '.'.join(parts[:k]) in titles]
        recs.append({"id": "core." + num.replace(".", "-"), "kind": "core", "scope": {}, "title": f"{num} {title}", "level": 2 if len(parts) == 1 else 3, "path": path[:1] if len(parts) > 1 else [],
                     "parent": ("core." + ".".join(parts[:-1]).replace(".", "-")) if len(parts) > 1 else None, "anchor": num, "html": body_html, "text": to_text(body_html), "refs": [], "source": meta})
    return recs, bks


def link_refs(recs):
    """Point every <a data-rule="anchor"> at a core record id; drop links that don't resolve."""
    by = {}
    for r in recs:
        if r.get("anchor"): by.setdefault(r["anchor"].lower(), r["id"])
    for r in recs:
        refs = set()
        def fix(m):
            t = by.get(m.group(1).lower())
            if t: refs.add(t); return f'<a data-rule="{t}">'
            return "\x00"
        h = re.sub(r'<a data-rule="([^"]*)">', fix, r["html"])
        # unresolved: remove the opening tag and its matching close (links never nest)
        while "\x00" in h:
            a = h.index("\x00"); b = h.find("</a>", a)
            h = h[:a] + (h[a + 1:b] + h[b + 4:] if b >= 0 else h[a + 1:])
        r["html"] = h; r["refs"] = sorted(refs)


def army_records(man, factions):
    recs, skipped = [], []
    for fid, (name, link) in factions.items():
        s = link.rstrip("/").rsplit("/", 1)[-1]
        p = D / "factions-raw" / f"{s}.html"
        if not p.exists(): skipped.append((fid, "page not fetched")); continue
        t = p.read_text(encoding="utf-8", errors="ignore")
        a = t.find('<a name="Army-Rules">')
        if a < 0: skipped.append((fid, "no Army Rules section")); continue
        h = re.compile(r'<h2[^>]*class="outline_header"[^>]*>').search(t, a)   # the Army Rules heading itself
        start = h.end() if h else a
        mo = re.compile(r'<h2[^>]*class="outline_header[^"]*"[^>]*>').search(t, start)   # the next top-level section ends it
        sec = t[start: mo.start()] if mo else t[start:]
        meta = {"site": "wahapedia", "url": link, "fetched": man.get(s, {}).get("fetched", ""), "page_sha256": man.get(s, {}).get("sha256", "")}
        n = 0
        for m in re.finditer(r"<(h[23])[^>]*>(.*?)</\1>(.*?)(?=<h[23][ >]|$)", sec, re.S):
            title = head_text(m.group(2)); body, refs = clean(m.group(3))
            if not title or not body: continue
            n += 1
            rid = f"army.{fid.lower()}.{slug(title)}"; k = 2
            while any(r["id"] == rid for r in recs): rid = f"army.{fid.lower()}.{slug(title)}-{k}"; k += 1
            recs.append({"id": rid, "kind": "army", "scope": {"faction": fid, "faction_name": name},
                         "title": title, "level": 3, "path": [name, "Army Rules"], "parent": None, "html": body, "text": to_text(body), "refs": [], "source": meta})
        if not n: skipped.append((fid, "Army Rules section empty"))
    return recs, skipped


def detachment_records(con, factions):
    recs = []
    q = """SELECT a.id,a.faction_id,a.name,a.legend,a.description,a.detachment,a.detachment_id FROM detachment_abilities a ORDER BY a.detachment_id,a.id"""
    for id_, fid, name, legend, desc, det, detid in con.execute(q):
        body, _ = clean((f'<p><i>{H.escape(legend)}</i></p>' if legend else "") + (desc or ""))
        recs.append({"id": f"det.{detid}.{id_}", "kind": "detachment", "scope": {"faction": fid, "faction_name": factions.get(fid, ("", ""))[0], "detachment": det, "detachment_id": detid},
                     "title": name, "level": 3, "path": [factions.get(fid, (fid, ""))[0], det], "parent": None, "html": body, "text": to_text(body), "refs": [],
                     "source": {"site": "wahapedia", "table": "Detachment_abilities.csv"}})
    return recs


def main():
    check = "--no-assert" not in sys.argv
    man = json.loads((D / "manifest.json").read_text()) if (D / "manifest.json").exists() else {}
    with open(D / "current" / "Factions.csv", encoding="utf-8-sig") as f:
        factions = {r["id"]: (r["name"], r["link"]) for r in csv.DictReader(f, delimiter="|")}
    con = sqlite3.connect(D / "wahapedia.db")
    core, bks = core_records(man)
    army, skipped = army_records(man, factions)
    det = detachment_records(con, factions)
    recs = core + army + det
    link_refs(recs)
    for r in recs: r["sha"] = sha(r["title"], r["html"])
    # --- sanity checks: stop rather than publish an empty/broken knowledge base
    problems = []
    if check:
        if len(core) < 200: problems.append(f"only {len(core)} core records (expected ~400)")
        ids = {r["id"] for r in core}
        for need in ("core.01-02", "core.12-08", "core.25-04"):
            if need not in ids: problems.append(f"missing core record {need}")
        if len(det) < 200: problems.append(f"only {len(det)} detachment abilities")
        have = {r["scope"]["faction"] for r in army}
        known_no_rules = {"UN", "TL", "UA"}
        for fid in factions:
            if fid not in have and fid not in known_no_rules: problems.append(f"no army rules for {fid} ({dict(skipped).get(fid, '?')})")
        bad = [r["id"] for r in recs if re.search(r"<(script|style|img|iframe|a\s+href)|on\w+=", r["html"], re.I)]
        if bad: problems.append(f"unsafe markup left in {bad[:3]}")
        if len({r['id'] for r in recs}) != len(recs): problems.append("duplicate record ids")
    if problems:
        print("BUILD FAILED, rules.jsonl not replaced:\n  - " + "\n  - ".join(problems), file=sys.stderr); return 1
    # --- diff vs previous
    OUT.mkdir(exist_ok=True)
    cur = OUT / "rules.jsonl"
    old = {}
    if cur.exists():
        for line in cur.open(encoding="utf-8"):
            r = json.loads(line); old[r["id"]] = r
        (OUT / "rules.previous.jsonl").write_bytes(cur.read_bytes())
    new = {r["id"]: r for r in recs}
    add = [i for i in new if i not in old]; rem = [i for i in old if i not in new]; chg = [i for i in new if i in old and new[i]["sha"] != old[i]["sha"]]
    with open(cur.with_suffix(".tmp"), "w", encoding="utf-8") as f:
        for r in recs: f.write(json.dumps(r, ensure_ascii=False) + "\n")
    cur.with_suffix(".tmp").replace(cur)
    (OUT / "books.json").write_text(json.dumps(bks, indent=1, ensure_ascii=False))
    # army_rules.json for api.py (legacy shape)
    ar = {}
    for r in army: ar.setdefault(r["scope"]["faction"], []).append({"name": r["title"], "description": r["html"]})
    (D / "army_rules.json").write_text(json.dumps(ar, ensure_ascii=False, indent=1))
    kinds = {}
    for r in recs: kinds[r["kind"]] = kinds.get(r["kind"], 0) + 1
    print(f"{len(recs)} records {kinds}; army rules for {len(ar)} factions; skipped: {skipped}")
    print(f"vs previous: +{len(add)} new, ~{len(chg)} changed, -{len(rem)} removed" + ("" if old else " (first build)"))
    if old:
        for lab, ids in (("new", add), ("changed", chg), ("removed", rem)):
            for i in ids[:25]: print(f"  {lab}: {i}")
            if len(ids) > 25: print(f"  ... {len(ids) - 25} more {lab}")
    print("books:", [(b["doc"], b["version"]) for b in bks])
    return 0


if __name__ == "__main__":
    sys.exit(main())
