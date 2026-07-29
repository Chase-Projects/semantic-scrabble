#!/usr/bin/env python3
"""Clean enwik9 (raw Wikipedia XML dump) into plain text — a Python port of
Matt Mahoney's wikifil.pl (the script that produces fil9/text8).

Keeps only article text, strips markup, lowercases, spells out digits,
reduces everything to [a-z ] tokens.

Usage: python3 scoring/clean_wiki.py data/enwik9 data/fil9
"""
import re
import sys
import time

RE_REF = re.compile(r"<ref[^<]*<\/ref>")
RE_XHTML = re.compile(r"<[^>]*>")
RE_URL = re.compile(r"\[http:[^] ]*")
RE_IMAGE = re.compile(r"\[\[image:[^\[\]]*\|", re.I)
RE_CATEGORY = re.compile(r"\[\[category:([^|\]]*)[^]]*\]\]", re.I)
RE_LANGLINK = re.compile(r"\[\[[a-z\-]*:[^\]]*\]\]")
RE_WIKILINK = re.compile(r"\[\[[^\|\]]*\|")
RE_TEMPLATE = re.compile(r"\{\{[^\}]*\}\}")
RE_BRACE = re.compile(r"\{[^\}]*\}")
RE_ENTITY = re.compile(r"&[^;]*;")
RE_TAG_SPAN = re.compile(r"<.*>", re.S)
RE_NONALPHA = re.compile(r"[^a-z]+")
DIGITS = str.maketrans({d: f" {w} " for d, w in zip(
    "0123456789",
    ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"],
)})


def clean_record(rec):
    rec = RE_TAG_SPAN.sub("", rec)
    rec = rec.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
    rec = RE_REF.sub("", rec)
    rec = RE_XHTML.sub("", rec)
    rec = RE_URL.sub("[", rec)
    rec = re.sub(r"\|thumb", "", rec, flags=re.I)
    rec = re.sub(r"\|left", "", rec, flags=re.I)
    rec = re.sub(r"\|right", "", rec, flags=re.I)
    rec = re.sub(r"\|\d+px", "", rec, flags=re.I)
    rec = RE_IMAGE.sub("", rec)
    rec = RE_CATEGORY.sub(r"[[\1]]", rec)
    rec = RE_LANGLINK.sub("", rec)
    rec = RE_WIKILINK.sub("[[", rec)
    rec = RE_TEMPLATE.sub("", rec)
    rec = RE_BRACE.sub("", rec)
    rec = rec.replace("[", "").replace("]", "")
    rec = RE_ENTITY.sub(" ", rec)
    rec = rec.lower().translate(DIGITS)
    return RE_NONALPHA.sub(" ", rec)


def main(src, dst):
    t0 = time.time()
    in_text = False
    n = 0
    with open(src, encoding="utf-8", errors="ignore") as f, open(dst, "w") as out:
        buf = ""
        while True:
            chunk = f.read(1 << 24)
            if not chunk:
                break
            buf += chunk
            records = buf.split(">")
            buf = records.pop()
            for rec in records:
                rec += ">"
                if "<text " in rec:
                    in_text = True
                if "#redirect" in rec.lower():
                    in_text = False
                if in_text:
                    if "</text" in rec:
                        in_text = False
                    out.write(clean_record(rec))
                    n += 1
            if n and n % 500000 < len(records):
                print(f"  {n:,} records, {time.time()-t0:.0f}s", flush=True)
    print(f"done: {n:,} text records in {time.time()-t0:.0f}s")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
