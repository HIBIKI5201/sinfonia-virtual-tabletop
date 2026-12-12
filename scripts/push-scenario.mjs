// scenario/private.json を gzip + base64 にして、GitHub Actions の Secret に登録する。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const LIMIT = 48 * 1024; // GitHub Secret の上限
const scenario = JSON.parse(readFileSync("scenario/private.json", "utf8"));
for (const key of ["title", "scenes", "actors", "tokens", "clues", "macros", "dissonance", "chase", "endings"]) {
  if (!(key in scenario)) throw new Error(`scenario/private.json に ${key} がありません。`);
}
const value = gzipSync(JSON.stringify(scenario), { level: 9 }).toString("base64");
if (value.length > LIMIT) throw new Error(`圧縮後 ${value.length} バイトで、Secret の上限 ${LIMIT} を超えています。`);
// 値は標準入力で渡し、コマンドラインや画面に残さない
execFileSync("gh", ["secret", "set", "SCENARIO_B64"], { input: value, stdio: ["pipe", "inherit", "inherit"] });
console.log(`SCENARIO_B64 を登録しました（${value.length} / ${LIMIT} バイト）。`);
console.log("反映するには Actions の「Deploy」を実行するか、main に push してください。");
