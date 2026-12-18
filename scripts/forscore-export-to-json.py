#!/usr/bin/env python3
"""Decode a forScore .4ss set-list export into JSON: [{title, composer, filename, identifier}].

    python3 scripts/forscore-export-to-json.py ~/Downloads/Footdrums.4ss > scripts/forscore-export.json

The export is a gzip'd NSKeyedArchiver plist. Order is the set-list order.
"""
import gzip, json, plistlib, sys

d = plistlib.loads(gzip.open(sys.argv[1]).read())
o = d["$objects"]

def u(x):
    if isinstance(x, plistlib.UID): return u(o[x.data])
    if isinstance(x, dict):
        if "NS.keys" in x: return {str(u(k)): u(v) for k, v in zip(x["NS.keys"], x["NS.objects"])}
        if "NS.objects" in x: return [u(v) for v in x["NS.objects"]]
        if "NS.string" in x: return x["NS.string"]
        return {k: u(v) for k, v in x.items() if k != "$class"}
    if isinstance(x, list): return [u(v) for v in x]
    return "" if isinstance(x, bytes) else x

setlist, files = u(d["$top"]["setlist"]), u(d["$top"]["files"])
out = []
for s, f in zip(setlist, files):
    composer = next((v for k, v in f.items() if k.endswith("|composer")), "")
    out.append({"title": s["Title"], "composer": composer, "filename": s.get("FilePath"), "identifier": s.get("Identifier")})
json.dump(out, sys.stdout, indent=1, ensure_ascii=False)
