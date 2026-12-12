// GM 1人 + PL 5人で1セッションを通し、秘匿漏れ・再接続・エラーを調べる。
// 使い方: npm run dev を起動した状態で GM_KEY=... npm run simulate [-- http://localhost:5173]
import { existsSync, readFileSync } from "node:fs";

const base = process.argv[2] ?? "http://localhost:5173";
const gmKey =
  process.env.GM_KEY ??
  (existsSync(".dev.vars") ? readFileSync(".dev.vars", "utf8").match(/^GM_KEY\s*=\s*"?([^"\r\n]+)/m)?.[1] : undefined);
if (!gmKey) throw new Error("GM_KEY を環境変数か .dev.vars で指定してください。");
const roomId = `sim-${Date.now().toString(36)}`;
const failures = [];
const check = (ok, label) => {
  if (!ok) failures.push(label);
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let sent = 0;
/** 接続中の全クライアント */
const everyone = [];

class Client {
  errors = [];
  raw = [];
  bytes = 0;
  fx = 0;
  syncs = 0;
  state = null;
  scenario = null;
  constructor(role, name, pass) {
    Object.assign(this, { role, name, pass });
  }
  async join() {
    const res = await fetch(`${base}/api/room/${roomId}/join`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ role: this.role, name: this.name, pass: this.pass }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(`${res.status} ${body.error}`);
    Object.assign(this, body);
    return this;
  }
  async connect() {
    this.state = null;
    this.ws = new WebSocket(`${base.replace(/^http/, "ws")}/api/room/${roomId}/ws`, ["vtt", this.token]);
    this.ws.onmessage = ({ data }) => {
      this.bytes += data.length;
      const msg = JSON.parse(data);
      if (this.role === "pl") this.raw.push(data);
      if (msg.type === "state:sync") {
        this.state = msg.state;
        this.syncs++;
      }
      if (msg.type === "gm:scenario") this.scenario = msg.scenario;
      if (msg.type === "fx") this.fx++;
      if (msg.type === "error") this.errors.push(msg.message);
    };
    for (let i = 0; i < 100 && !this.state; i++) await sleep(20);
    if (!this.state) throw new Error(`${this.name} が接続できません`);
    if (!everyone.includes(this)) everyone.push(this);
    return this;
  }
  async send(msg) {
    sent++;
    // 全員への配信か、送信者へのエラー返信が届くまで待つ
    const errors = this.errors.length;
    const syncs = everyone.map((c) => c.syncs);
    this.ws.send(JSON.stringify(msg));
    for (let i = 0; i < 500; i++) {
      if (this.errors.length > errors || everyone.every((c, n) => c.syncs > syncs[n])) return;
      await sleep(10);
    }
    throw new Error(`${msg.type} に応答がありません`);
  }
  get actorId() {
    return this.state.actors.find((a) => a.ownerPlayerId === this.playerId).actorId;
  }
}

const gm = await new Client("gm", "GM", gmKey).join();
await gm.connect();
const pls = [];
for (let i = 1; i <= 5; i++) pls.push(await (await new Client("pl", `PL${i}`, `pass-${i}`).join()).connect());
await sleep(100);
check(gm.state.connected.length === 6, "6人が同時に接続している");
const refused = (client) => client.join().then(() => false, () => true);
check(await refused(new Client("pl", "PL6", "pass-6")), "6人目のPLは入室できない");
check(await refused(new Client("pl", "PL1", "wrong-pass")), "合言葉が違うと他人の名前で入れない");
check(await refused(new Client("gm", "GM", "wrong-key")), "GMキーが違うとGMになれない");

/** 残っている割り込みを全部さばく */
async function settle() {
  for (let i = 0; i < 80; i++) {
    const p = gm.state.pendings[0];
    if (!p) return;
    const who = pls.find((c) => c.playerId === p.playerId) ?? gm;
    if (p.kind === "roll") await who.send({ type: "pending:roll", pendingId: p.id, choice: "accept" });
    else if (p.kind === "reaction") await who.send({ type: "pending:reaction", pendingId: p.id, reaction: p.options[0] });
    else if (p.kind === "san") {
      await sleep(Math.max(0, p.notBefore - Date.now()) + 20);
      await who.send({ type: "pending:san", pendingId: p.id });
    } else if (p.kind === "gunfire") await who.send({ type: "pending:gunfire", pendingId: p.id, choice: "cover" });
    else await gm.send({ type: "pending:cancel", pendingId: p.id });
  }
  check(false, "割り込みが無限に続かない");
}

async function round(makeAction) {
  for (const [i, pl] of pls.entries()) {
    const action = makeAction(pl, i);
    await pl.send({ type: "action:reserve", actorId: pl.actorId, isSecret: false, ...action });
    const mine = pl.state.actionQueue.find((a) => a.actorId === pl.actorId && a.status === "queued");
    if (mine) await pl.send({ type: "action:lock", actionId: mine.actionId });
  }
  // 全員がロックすると自動で解決フェーズに入る。行動できない人がいた場合だけ手動で始める
  if (gm.state.session.phase === "declaration") await gm.send({ type: "action:begin_resolution" });
  for (let i = 0; i < 30 && gm.state.session.phase === "resolution"; i++) {
    await settle();
    if (!gm.state.session.activeActionId) break;
    await gm.send({ type: "action:resolve_next" });
  }
  await settle();
  if (gm.state.session.phase === "resolution") await gm.send({ type: "action:next_round" });
}

const { scenario } = gm;
const MARK = `secret-${roomId}`;
for (const scene of scenario.scenes) {
  if (scene.sceneId !== gm.state.session.activeSceneId) await gm.send({ type: "scene:switch", sceneId: scene.sceneId });
  check(pls.every((p) => p.state.scene.sceneId === scene.sceneId), `シーン ${scene.code} に全員が移動した`);
  await round((pl, i) =>
    i === 0
      ? { actionType: "other", payload: { summary: `${MARK}-${scene.sceneId}` }, isSecret: true }
      : { actionType: "investigate", payload: { summary: "周囲を調べる", skillName: "目星" } }
  );
  if (scene.sceneId !== scenario.chase.sceneId) continue;

  await gm.send({
    type: "chase:start",
    runnerIds: pls.map((p) => p.actorId),
    pursuerIds: scenario.chase.pursuerIds,
    escortPresent: true,
  });
  await settle();
  check(pls.every((p) => p.state.chase), "チェイスが全員に表示された");
  await gm.send({ type: "dissonance:fire", output: "normal" });
  await settle();
  for (let i = 0; i < 3 && gm.state.chase && !gm.state.chase.goalReached; i++) {
    await round((pl) => {
      const spot = pl.state.chase.participants.find((p) => p.actorId === pl.actorId)?.spot ?? 1;
      const next = pl.state.chase.spots.find((s) => s.index === spot + 1);
      const branchId = next?.branches[0]?.id;
      return { actionType: "chase_move", payload: { summary: "走る", steps: 1, ...(branchId ? { branchId } : {}) } };
    });
  }
  await gm.send({ type: "chase:end" });
}
await settle();

// 秘匿: PL に届いた生データに、権限のない情報が一度も含まれていないこと
const wire = pls.map((p) => p.raw.join("\n"));
check(wire.slice(1).every((w) => !w.includes(MARK)), "他PLの秘匿行動が通信内容に含まれない");
check(wire[0].includes(MARK), "本人には自分の秘匿行動が届いている");
const hidden = [
  ...scenario.scenes.flatMap((s) => [...s.gmNotes, ...s.pins.map((p) => p.gmNote)]),
  ...scenario.clues.map((c) => c.gmNote),
  ...scenario.chase.spots.map((s) => s.gmNote),
].filter((t) => t.length >= 6);
const locked = gm.state.clues.filter((c) => c.unlockedFor.type === "gm_only").map((c) => c.contentMarkdown);
const inJson = (text) => JSON.stringify(text).slice(1, -1);
check(wire.every((w) => hidden.every((t) => !w.includes(inJson(t)))), `GM専用メモ ${hidden.length}件が届いていない`);
check(wire.every((w) => locked.every((t) => !w.includes(inJson(t)))), `未公開の資料 ${locked.length}件が届いていない`);

// 特定のPLにだけ資料を見せる
const target = gm.state.clues.find((c) => c.unlockedFor.type === "gm_only");
if (target) {
  await gm.send({ type: "clue:unlock", clueId: target.clueId, visibility: { type: "allow", playerIds: [pls[0].playerId] } });
  const sees = (p) => p.state.clues.some((c) => c.clueId === target.clueId);
  check(sees(pls[0]) && !pls.slice(1).some(sees), "資料を1人のPLにだけ公開できる");
}

// PL は GM の操作ができない
const before = gm.state.session.activeSceneId;
pls[1].errors.length = 0;
await pls[1].send({ type: "scene:switch", sceneId: scenario.scenes[0].sceneId });
check(pls[1].errors.length === 1 && gm.state.session.activeSceneId === before, "PLはシーンを切り替えられない");

// 全員が切断しても、同じトークンで続きから再開できる
const snapshot = ({ session, actors, clues, logs }) => JSON.stringify({ session, actors, clues, logs: logs.length });
const saved = [gm, ...pls].map((c) => snapshot(c.state));
for (const c of [gm, ...pls]) c.ws.close();
await sleep(500);
for (const c of [gm, ...pls]) await c.connect();
check([gm, ...pls].every((c, i) => snapshot(c.state) === saved[i]), "全員が再接続しても状態が変わらない");

const errors = [gm, ...pls.filter((_, i) => i !== 1)].flatMap((c) => c.errors.map((e) => `${c.name}: ${e}`));
check(errors.length === 0, `想定外のエラーがない ${[...new Set(errors)].slice(0, 5).join(" / ")}`);
const kb = Math.round([gm, ...pls].reduce((n, c) => n + c.bytes, 0) / 1024);
console.log(`\n送信 ${sent}件 / 受信 合計${kb}KB / 演出 ${pls[0].fx}回 / ログ ${gm.state.logs.length}件`);
for (const c of [gm, ...pls]) c.ws.close();
console.log(failures.length ? `失敗 ${failures.length}件` : "すべて成功");
process.exit(failures.length ? 1 : 0);
