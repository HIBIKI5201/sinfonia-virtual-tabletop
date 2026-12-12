// 非公開シナリオの本文が、公開される場所に混ざっていないか調べる。
// 対象: クライアントのビルド結果（dist/client）と、Git で追跡しているファイル。
// CI のログも公開されるため、見つかった文字列そのものは表示しない。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

function readPrivate() {
  if (process.env.SCENARIO_B64) {
    return gunzipSync(Buffer.from(process.env.SCENARIO_B64, "base64")).toString("utf8");
  }
  return existsSync("scenario/private.json") ? readFileSync("scenario/private.json", "utf8") : null;
}

/** [場所, 文字列] の一覧。技能名などの短い一般語は対象外 */
function* strings(value, path = "") {
  if (typeof value === "string") {
    if (/(^|\.)(skill|skills|counterSkills|extraSkills|pursuerFogSkill|background|bgm|ambient)(\.|$)/.test(path)) return;
    for (const part of value.replace(/\*\*/g, "").split(/[。\n]/)) {
      const text = part.trim();
      if (text.length >= 6 && /[^\x00-\x7f]/.test(text)) yield [path, text];
    }
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) yield* strings(child, path ? `${path}.${key}` : key);
  }
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]
  );
}

function trackedFiles() {
  try {
    return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
      .split("\0")
      .filter((f) => f && existsSync(f));
  } catch {
    return [];
  }
}

const raw = readPrivate();
if (!raw) {
  console.log("[leak] 非公開シナリオがないため、検査を省略しました。");
  process.exit(0);
}
const sample = readFileSync("scenario/sample.json", "utf8");
const needles = [...strings(JSON.parse(raw))].filter(([, text]) => !sample.includes(text));
const files = [...(existsSync("dist/client") ? walk("dist/client") : []), ...trackedFiles()];
if (files.some((f) => /(^|[\\/])private[^\\/]*\.json$/.test(f))) {
  console.error("[leak] 非公開シナリオのファイルが公開対象に含まれています。");
  process.exit(1);
}

let leaks = 0;
for (const file of files) {
  const text = readFileSync(file, "utf8");
  for (const [path, needle] of needles) {
    if (!text.includes(needle)) continue;
    leaks++;
    console.error(`[leak] ${file} に ${path} の文字列が含まれています。`);
  }
}
console.log(`[leak] ${files.length}ファイルを${needles.length}個の文字列で検査: 一致 ${leaks}件`);
process.exit(leaks > 0 ? 1 : 0);
