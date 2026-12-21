#!/usr/bin/env node
// Tidy photographer names in public/img/actors/credits.json left by older
// parser versions (template remnants, "None visible/" placeholders).
import { readFileSync, writeFileSync } from "node:fs";
const F = new URL("../public/img/actors/credits.json", import.meta.url);
const c = JSON.parse(readFileSync(F, "utf8"));
for (const v of Object.values(c)) {
  const who = v.photographer.replace(/^reator:/i, "").replace(/^(?:none visible|unknown|not stated)\s*[/,;-]\s*/i, "").trim() || "Unknown photographer";
  v.photographer = who;
  v.attribution = `${who}, ${v.licence}, via Wikimedia Commons`;
}
writeFileSync(F, JSON.stringify(c, null, 1));
console.log(Object.keys(c).length, "credits tidied");
