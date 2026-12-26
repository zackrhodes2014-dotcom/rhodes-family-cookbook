#!/usr/bin/env python3
"""Generate neural MP3 clips for the Rhodes Family Cookbook speaker buttons.

Uses the same ingredient scaling logic as app.js, then edge-tts
(en-US-EmmaMultilingualNeural). Re-run after adding or editing recipes:

    python3 scripts/generate-audio.py
"""

import asyncio
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VOICE = "en-US-EmmaMultilingualNeural"
CLIPS_PATH = ROOT / "scripts" / ".clips.json"


def dump_clips() -> list[dict]:
    script = r'''
import fs from "node:fs";
const src = fs.readFileSync(process.argv[1], "utf8");
const start = src.indexOf("  const UNICODE");
const end = src.indexOf("  function scaleServings");
if (start < 0 || end < 0) throw new Error("Could not find scaleIngredient in app.js");
const scaleIngredient = new Function(src.slice(start, end) + "\nreturn scaleIngredient;")();
const data = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const recipes = Array.isArray(data) ? data : data.recipes;
const clips = [];
for (const recipe of recipes) {
  (recipe.steps || []).forEach((step, i) => {
    clips.push({
      key: recipe.id + "|step|" + i,
      path: "audio/" + recipe.id + "/step-" + i + ".mp3",
      text: "Step " + (i + 1) + ". " + step,
    });
  });
  (recipe.ingredientGroups || []).forEach((group, g) => {
    (group.items || []).forEach((item, i) => {
      const standard = scaleIngredient(item, 1);
      const base = "audio/" + recipe.id + "/ing-" + g + "-" + i;
      clips.push({
        key: recipe.id + "|ing|" + g + "|" + i + "|1",
        path: base + "-1.mp3",
        text: standard,
      });
      for (const factor of [0.5, 2]) {
        const scaled = scaleIngredient(item, factor);
        clips.push({
          key: recipe.id + "|ing|" + g + "|" + i + "|" + factor,
          path: scaled === standard ? base + "-1.mp3" : base + "-" + factor + ".mp3",
          text: scaled,
        });
      }
    });
  });
}
process.stdout.write(JSON.stringify(clips));
'''
    result = subprocess.run(
        ["node", "-e", script, str(ROOT / "app.js"), str(ROOT / "recipes.json")],
        check=True,
        capture_output=True,
        text=True,
    )
    return json.loads(result.stdout)


async def synthesize(text: str, dest: Path, sem: asyncio.Semaphore) -> None:
    import edge_tts

    dest.parent.mkdir(parents=True, exist_ok=True)
    async with sem:
        for attempt in range(4):
            try:
                communicate = edge_tts.Communicate(text, VOICE)
                await communicate.save(str(dest))
                if dest.stat().st_size < 500:
                    raise RuntimeError(f"tiny file {dest}")
                return
            except Exception as exc:
                if attempt == 3:
                    raise
                print(f"retry {dest.name}: {exc}", file=sys.stderr)
                await asyncio.sleep(1.5 * (attempt + 1))


async def main() -> None:
    clips = dump_clips()
    unique: dict[str, str] = {}
    for clip in clips:
        unique.setdefault(clip["path"], clip["text"])

    sem = asyncio.Semaphore(4)
    tasks = []
    for rel, text in unique.items():
        dest = ROOT / rel
        if dest.exists() and dest.stat().st_size > 500:
            continue
        tasks.append(synthesize(text, dest, sem))
    print(f"generating {len(tasks)} of {len(unique)} clips with {VOICE}")
    if tasks:
        await asyncio.gather(*tasks)

    manifest = {
        "voice": VOICE,
        "clips": {clip["key"]: clip["path"] for clip in clips},
        "text": {clip["key"]: clip["text"] for clip in clips},
    }
    out = ROOT / "audio" / "manifest.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {out} with {len(manifest['clips'])} keys and {len(unique)} files")


if __name__ == "__main__":
    asyncio.run(main())
