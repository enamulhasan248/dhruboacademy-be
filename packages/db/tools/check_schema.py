#!/usr/bin/env python3
"""Offline sanity checks for prisma/schema.prisma (complements `prisma validate`).

Checks
  * every relation field has exactly one back-relation on the other model
  * relations between the same two models are named when ambiguous
  * @relation(fields/references) point at existing scalars; references are
    @id / @unique / a full @@unique / @@id
  * every FK side declares onDelete: Restrict and onUpdate: Restrict
  * @@unique / @@index / @@id list existing fields
  * table and column names are unique
"""
from __future__ import annotations

import re
import sys
from collections import defaultdict
from pathlib import Path

SCHEMA = Path(__file__).resolve().parent.parent / "prisma" / "schema.prisma"
SCALARS = {"String", "Int", "BigInt", "Boolean", "DateTime", "Decimal", "Json", "Float", "Bytes"}

text = SCHEMA.read_text(encoding="utf-8")
enums = set(re.findall(r"^enum\s+(\w+)\s*\{", text, re.M))
models: dict[str, dict] = {}
for m in re.finditer(r"^model\s+(\w+)\s*\{(.*?)^\}", text, re.M | re.S):
    name, body = m.group(1), m.group(2)
    fields, blocks = {}, []
    for line in body.splitlines():
        s = line.strip()
        if not s or s.startswith("//"):
            continue
        if s.startswith("@@"):
            blocks.append(s)
            continue
        parts = s.split(None, 2)
        fname, ftype = parts[0], parts[1]
        attrs = parts[2] if len(parts) > 2 else ""
        base = ftype.rstrip("?").replace("[]", "")
        fields[fname] = dict(type=ftype, base=base, attrs=attrs,
                             list=ftype.endswith("[]"), optional=ftype.endswith("?"))
    models[name] = dict(fields=fields, blocks=blocks)

errors: list[str] = []
tables = defaultdict(list)

def rel_name(attrs: str) -> str | None:
    m = re.search(r'@relation\(\s*"([^"]+)"', attrs) or re.search(r'@relation\([^)]*name:\s*"([^"]+)"', attrs)
    return m.group(1) if m else None

def list_arg(attrs: str, key: str) -> list[str]:
    m = re.search(key + r":\s*\[([^\]]*)\]", attrs)
    return [x.strip() for x in m.group(1).split(",")] if m else []

for mname, model in models.items():
    fields = model["fields"]
    tm = [b for b in model["blocks"] if b.startswith("@@map")]
    table = re.search(r'"([^"]+)"', tm[0]).group(1) if tm else mname
    tables[table].append(mname)
    cols = defaultdict(list)
    uniques = []
    for fname, f in fields.items():
        if f["base"] in SCALARS or f["base"] in enums:
            cm = re.search(r'@map\("([^"]+)"\)', f["attrs"])
            cols[cm.group(1) if cm else fname].append(fname)
            if "@id" in f["attrs"] or "@unique" in f["attrs"]:
                uniques.append({fname})
        elif f["base"] not in models:
            errors.append(f"{mname}.{fname}: unknown type {f['base']}")
    for c, fs in cols.items():
        if len(fs) > 1:
            errors.append(f"{mname}: column {c} mapped by {fs}")
    for b in model["blocks"]:
        if b.startswith(("@@unique", "@@index", "@@id")):
            flds = [x.strip() for x in re.search(r"\[([^\]]*)\]", b).group(1).split(",")]
            for x in flds:
                if x not in fields:
                    errors.append(f"{mname}: {b} references missing field {x}")
            if b.startswith(("@@unique", "@@id")):
                uniques.append(set(flds))
    model["uniques"] = uniques

for t, ms in tables.items():
    if len(ms) > 1:
        errors.append(f"table {t} mapped by {ms}")

# relations
for mname, model in models.items():
    for fname, f in model["fields"].items():
        if f["base"] not in models:
            continue
        other = f["base"]
        rn = rel_name(f["attrs"])
        # candidates on other side
        cands = [(on, of) for on, of in models[other]["fields"].items()
                 if of["base"] == mname and rel_name(of["attrs"]) == rn and not (other == mname and on == fname)]
        if len(cands) != 1:
            errors.append(f"{mname}.{fname} -> {other}: {len(cands)} back-relations (name={rn})")
        # ambiguity: more than one relation between the pair needs names
        same_pair = [x for x, y in model["fields"].items() if y["base"] == other]
        if len(same_pair) > 1 and rn is None and other != mname:
            errors.append(f"{mname}.{fname}: unnamed relation but {len(same_pair)} relations to {other}")
        flds = list_arg(f["attrs"], "fields")
        refs = list_arg(f["attrs"], "references")
        if flds:
            for x in flds:
                if x not in model["fields"]:
                    errors.append(f"{mname}.{fname}: fields [{x}] missing")
            for x in refs:
                if x not in models[other]["fields"]:
                    errors.append(f"{mname}.{fname}: references [{x}] missing on {other}")
            if set(refs) not in models[other]["uniques"]:
                errors.append(f"{mname}.{fname}: references {refs} is not unique on {other}")
            if len(flds) != len(refs):
                errors.append(f"{mname}.{fname}: fields/references length differ")
            if "onDelete: Restrict" not in f["attrs"] or "onUpdate: Restrict" not in f["attrs"]:
                errors.append(f"{mname}.{fname}: missing onDelete/onUpdate Restrict")
            # optional relation must be optional if any fk optional
            fk_optional = any(model["fields"][x]["optional"] for x in flds if x in model["fields"])
            if fk_optional and not f["optional"]:
                errors.append(f"{mname}.{fname}: FK optional but relation required")
            if not fk_optional and f["optional"]:
                errors.append(f"{mname}.{fname}: FK required but relation optional")
            # one-to-one back side must be unique
            back = cands[0][1] if len(cands) == 1 else None
            if back and not back["list"] and set(flds) not in model["uniques"]:
                errors.append(f"{mname}.{fname}: 1:1 relation needs @unique on {flds}")
        elif not f["list"]:
            back = cands[0][1] if len(cands) == 1 else None
            if back and not list_arg(back["attrs"], "fields"):
                errors.append(f"{mname}.{fname}: neither side of the relation has fields")

print(f"{len(models)} models, {len(enums)} enums, {sum(len(m['fields']) for m in models.values())} fields")
if errors:
    print("\n".join("ERROR " + e for e in errors))
    sys.exit(1)
print("schema checks passed")
