#!/usr/bin/env python3
"""Load wahapedia-data/current/*.csv into SQLite (wahapedia-data/wahapedia.db)."""
import csv, re, sqlite3, sys
from pathlib import Path
import paths

ROOT = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else paths.DATA
DB = ROOT / "wahapedia.db"
csv.field_size_limit(sys.maxsize)

BRACKET = re.compile(r"YOUR (\d+)(?:ST|ND|RD|TH)(?: TO (\d+)(?:ST|ND|RD|TH))?(\+)?", re.I)

def normalise_costs(con):
    """The export interleaves price rows with header rows ('YOUR 1ST UNIT COSTS', 'WARGEAR OPTIONS', <div class=dsHeaderComp>).
    Rebuild datasheets_models_cost as clean rows: description, cost, copy_from, copy_to (NULL = no upper limit), upgrade ('1' = per-wargear
    surcharge such as 'per Hades lascannon'). The original is kept as datasheets_models_cost_raw. Where a datasheet has several price contexts
    (Agents of the Imperium: detachment vs assigned agent) only the first is kept."""
    con.execute("DROP INDEX IF EXISTS datasheets_models_cost_datasheet_id")
    con.execute("ALTER TABLE datasheets_models_cost RENAME TO datasheets_models_cost_raw")
    con.execute("CREATE TABLE datasheets_models_cost (datasheet_id TEXT, line TEXT, description TEXT, cost TEXT, copy_from INTEGER, copy_to INTEGER, upgrade TEXT)")
    con.execute("CREATE INDEX datasheets_models_cost_datasheet_id ON datasheets_models_cost(datasheet_id)")
    rows = con.execute("SELECT datasheet_id, line, description, cost FROM datasheets_models_cost_raw ORDER BY datasheet_id, CAST(line AS INT)").fetchall()
    out, cur, lo, hi, upg, ctx, seen_ctx, comp = [], None, 1, None, False, 0, False, []
    for ds, line, desc, cost in rows:
        if ds != cur: cur, lo, hi, upg, ctx, seen_ctx, comp = ds, 1, None, False, 0, False, []
        d, c = (desc or "").strip(), (cost or "").strip()
        if "dsHeaderAoI" in d:
            if seen_ctx: ctx += 1
            seen_ctx = True; continue
        if "dsHeaderComp" in d:
            comp.append(re.sub(r"<[^>]+>", "", d).strip()); continue
        if not c:
            if d.upper().startswith("WARGEAR OPTIONS"): upg = True
            else:
                m = BRACKET.search(d); upg = False
                if m: lo, hi = int(m.group(1)), (int(m.group(2)) if m.group(2) else (None if m.group(3) else int(m.group(1))))
                else: lo, hi = 1, None
            continue
        if ctx > 0: continue
        out.append([ds, line, d, c.replace(",", ""), lo, hi, "1" if upg else "", ", ".join(x for x in comp if not x.startswith("0 "))])
        comp = []
    # Two tiers with the same label (Wolf Guard Headtakers: '6 models' with and without wolves) are told apart by their composition.
    count = {}
    for r in out: count[(r[0], r[2], r[4])] = count.get((r[0], r[2], r[4]), 0) + 1
    names, nth = {}, {}   # later brackets repeat the same labels in the same order, so reuse the first bracket's names
    for r in out:
        base = r[2]
        if count[(r[0], base, r[4])] > 1:
            k = (r[0], base, r[4]); nth[k] = nth.get(k, 0) + 1
            if r[7]: names[(r[0], base, nth[k])] = f"{base} ({r[7]})"
            r[2] = names.get((r[0], base, nth[k]), base)
    out = [tuple(r[:7]) for r in out]
    con.executemany("INSERT INTO datasheets_models_cost VALUES (?,?,?,?,?,?,?)", out)

def main():
    tmp = DB.with_suffix(".tmp")
    tmp.unlink(missing_ok=True)
    con = sqlite3.connect(tmp)
    for f in sorted((ROOT / "current").glob("*.csv")):
        with open(f, encoding="utf-8-sig", newline="") as fh:
            rows = list(csv.reader(fh, delimiter="|"))
        cols = [c for c in rows[0] if c]          # drop trailing empty column
        n = len(cols)
        data = [r[:n] + [""] * (n - len(r)) for r in rows[1:] if r]
        table = f.stem.lower()
        con.execute(f'CREATE TABLE {table} ({", ".join(f"[{c}] TEXT" for c in cols)})')  # nosec B608 - table and column names come from the export's own CSV files, not user input
        con.executemany(f'INSERT INTO {table} VALUES ({",".join("?" * n)})', data)  # nosec B608 - table name comes from the export's own CSV file names
        for c in cols:
            if c in ("id", "datasheet_id", "faction_id", "detachment_id", "leader_id", "attached_id"):
                con.execute(f"CREATE INDEX {table}_{c} ON {table}([{c}])")
        print(f"{table:34} {len(data):>6} rows")
    normalise_costs(con)
    con.commit(); con.close()
    tmp.replace(DB)
    print("->", DB)

if __name__ == "__main__":
    main()
