#!/usr/bin/env node
// Tidy photographer names in public/img/actors/credits.json left by older
// parser versions (template remnants, "None visible/" placeholders).
import { readFileSync, rmSync, writeFileSync } from "node:fs";
const F = new URL("../public/img/actors/credits.json", import.meta.url);
const c = JSON.parse(readFileSync(F, "utf8"));
for (const [name, v] of Object.entries(c)) {
  // Stock agencies claim rights whatever the tag says: drop such photos.
  if (/getty|alamy|shutterstock|corbis|associated press/i.test(v.photographer)) {
    rmSync(new URL(v.file, F), { force: true });
    delete c[name];
    console.log("dropped", name);
    continue;
  }
  const who = v.photographer.replace(/^reator:/i, "").replace(/^(?:none visible|unknown|not stated)\s*[/,;-]\s*/i, "").trim() || "Unknown photographer";
  v.photographer = who;
  v.attribution = `${who}, ${v.licence}, via Wikimedia Commons`;
}
writeFileSync(F, JSON.stringify(c, null, 1));
console.log(Object.keys(c).length, "credits tidied");
