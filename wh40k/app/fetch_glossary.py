#!/usr/bin/env python3
"""Collect Wahapedia's own hover-tooltip text (keywords, weapon abilities, core rule terms).

Wahapedia embeds the tooltip text in each datasheet page (div.tooltip_templates); it is not in the CSV export.
We fetch the datasheet pages for the units in rosters/*.json (plus a few extras covering other unit types),
parse the templates (data only, never executed) and write wahapedia-data/glossary.json.
Raw pages go to wahapedia-data/glossary-raw/ (untrusted downloads, own directory). ~1 request/second.
Usage: fetch_glossary.py [--refresh]
"""
import json, re, sys, time, html, urllib.request
from pathlib import Path
import api
import paths
HERE = Path(__file__).resolve().parent
RAW = paths.DATA / "glossary-raw"; RAW.mkdir(parents=True, exist_ok=True)
OUT = paths.DATA / "glossary.json"
EXTRA = ["Land Raider", "Knight Paladin", "Stormhawk Interceptor", "Hive Tyrant", "Tzaangor Shaman", "Bloodthirster",
         "Canoptek Doomstalker", "Doomsday Ark", "Night Scythe", "Transcendent C’tan", "Sunforge", "Stormsurge", "Ghostkeel Battlesuit",
         "Chaos Space Marines", "Kroot Carnivores", "Chaos Predator Destructor", "Dreadnought", "Hellbrute", "Orikan The Diviner"]

def page(url, refresh):
    f = RAW / (re.sub(r"\W+", "_", url) + ".html")
    if f.exists() and not refresh: return f.read_text(errors="ignore")
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (personal reference tool)"})
    t = urllib.request.urlopen(req, timeout=40).read().decode("utf-8", "ignore"); f.write_text(t); time.sleep(1.0); return t  # nosec B310 - fixed https URLs only

def tooltips(t):
    i = t.find('class="tooltip_templates"')
    if i < 0: return {}
    seg = t[i:]; out = {}
    parts = re.split(r'<span id="(tooltip[^"]*)">', seg)
    for k in range(1, len(parts), 2):
        body = parts[k + 1]
        m = re.search(r'<div class="tooltip_header">(.*?)</div>', body, re.S)
        if not m: continue
        name = html.unescape(re.sub(r"<[^>]+>", "", m.group(1))).strip()
        rest = body[m.end():]
        rest = re.split(r'</span>\s*(?=<span id="tooltip|</div>)', rest)[0]
        rest = re.sub(r'<a [^>]*><div class="tooltip_link"></div></a>', "", rest)
        rest = re.sub(r'<p class="[^"]*(?:legend|Legend)[^"]*">.*?</p>', "", rest, flags=re.S)   # fluff
        rest = re.sub(r"<br\s*/?>", " ", rest)
        text = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", "", rest))).strip()
        if name and text: out[name.lower()] = {"name": name, "text": text}
    return out

def main():
    refresh = "--refresh" in sys.argv
    urls = []
    for r in api._load_rosters().values():
        for u in r["units"]:
            row = api.q("SELECT link FROM datasheets WHERE name=? AND faction_id=?", u["datasheet"], r["faction_id"]) or api.q("SELECT link FROM datasheets WHERE name=?", u["datasheet"])
            if row: urls.append(row[0]["link"])
    for n in EXTRA:
        row = api.q("SELECT link FROM datasheets WHERE name=?", n)
        if row: urls.append(row[0]["link"])
    urls = list(dict.fromkeys(urls)); g = {}
    for k, u in enumerate(urls):
        try: g.update({a: b for a, b in tooltips(page(u, refresh)).items() if a not in g})
        except Exception as e: print("fail", u, e)
        print(k + 1, len(urls), len(g), flush=True)
    OUT.write_text(json.dumps(dict(sorted(g.items())), indent=1, ensure_ascii=False))
    print("wrote", OUT, len(g))
main()
