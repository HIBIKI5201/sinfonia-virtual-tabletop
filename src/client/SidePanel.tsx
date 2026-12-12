import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { DIFFICULTY_LABELS, LEVEL_LABELS, getSkillValue, normalizeSkillName } from "../shared/coc";
import { parseIacharaCocofoliaJson } from "../shared/iacharaParser";
import type { Actor, ActorView, ClueItem, Difficulty, LogEntry, ProjectedRoomState, Weapon } from "../shared/types";
import { uploadImage, type Credentials, type Send } from "./net";
import { useNow } from "./Pending";
import { skillOptions } from "./QueuePanel";

const STAT_LABELS = [
  ["str", "STR"],
  ["con", "CON"],
  ["siz", "SIZ"],
  ["dex", "DEX"],
  ["app", "APP"],
  ["int", "INT"],
  ["pow", "POW"],
  ["edu", "EDU"],
] as const;

/** 資料本文で使う最小限の Markdown（太字と改行）。HTML は解釈しない */
export function RichText({ text }: { text: string }) {
  return (
    <div className="rich">
      {text.split(/\n{2,}/).map((block, i) => (
        <p key={i}>
          {block.split(/(\*\*[^*]+\*\*)/).map((part, j): ReactNode =>
            part.startsWith("**") && part.endsWith("**") ? <strong key={j}>{part.slice(2, -2)}</strong> : part
          )}
        </p>
      ))}
    </div>
  );
}

export function ImageButton({
  credentials,
  kind,
  target,
  label,
}: {
  credentials: Credentials;
  kind: "avatar" | "scene" | "clue";
  target: string;
  label: string;
}) {
  const [status, setStatus] = useState<string | null>(null);
  const onChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    setStatus("送信中…");
    try {
      await uploadImage(credentials, kind, target, file);
      setStatus(null);
    } catch (err) {
      setStatus((err as Error).message);
    }
    input.value = "";
  };
  return (
    <label className="button small">
      {status ?? label}
      <input type="file" accept="image/*" onChange={onChange} hidden />
    </label>
  );
}

function NumberField({ label, value, max, onCommit }: { label: string; value: number; max?: number; onCommit: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const n = Number(text);
    if (text.trim() !== "" && Number.isFinite(n) && n !== value) onCommit(n);
    else setText(String(value));
  };
  return (
    <label className="vital">
      <span>{label}</span>
      <input
        inputMode="numeric"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
      {max !== undefined && <small>/{max}</small>}
    </label>
  );
}

function ImportBox({ actor, send }: { actor: Actor; send: Send }) {
  const [raw, setRaw] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const run = () => {
    try {
      const data = parseIacharaCocofoliaJson(raw);
      send({ type: "actor:import_iachara", actorId: actor.actorId, data });
      setRaw("");
      setMessage(`「${data.name}」を取り込みました（技能${Object.keys(data.skills).length}件）`);
    } catch (err) {
      setMessage((err as Error).message);
    }
  };
  return (
    <details open={Object.keys(actor.skills).length === 0}>
      <summary>いあキャラから取り込む</summary>
      <textarea
        rows={3}
        placeholder="「ココフォリア駒出力」でコピーした内容を貼り付け"
        value={raw}
        onChange={(e) => setRaw(e.target.value)}
        aria-label="ココフォリア駒出力のJSON"
      />
      <button className="small primary" disabled={!raw.trim()} onClick={run}>
        取り込む
      </button>
      {message && <p className="hint">{message}</p>}
    </details>
  );
}

function WeaponEditor({ actor, send }: { actor: Actor; send: Send }) {
  const empty: Weapon = { name: "", skill: "近接戦闘（格闘）", damage: "1d4", firearm: false, impale: false };
  const [weapon, setWeapon] = useState(empty);
  const save = (weapons: Weapon[]) => send({ type: "actor:patch", actorId: actor.actorId, patch: { weapons } });
  return (
    <details>
      <summary>武器（{actor.weapons.length}）</summary>
      <ul className="plain">
        {actor.weapons.map((w, i) => (
          <li key={i} className="row">
            <span className="grow">
              {w.name}　{w.damage}
              <span className="muted">
                {" "}
                〈{w.skill}〉{w.impale && "貫通"}
              </span>
            </span>
            <button className="small" onClick={() => save(actor.weapons.filter((_, j) => j !== i))}>
              削除
            </button>
          </li>
        ))}
      </ul>
      <div className="row">
        <input placeholder="名前" value={weapon.name} onChange={(e) => setWeapon({ ...weapon, name: e.target.value })} aria-label="武器名" />
        <input placeholder="1d6" size={6} value={weapon.damage} onChange={(e) => setWeapon({ ...weapon, damage: e.target.value })} aria-label="ダメージ" />
        <input placeholder="技能" value={weapon.skill} onChange={(e) => setWeapon({ ...weapon, skill: e.target.value })} aria-label="武器の技能" />
        <label className="check">
          <input type="checkbox" checked={weapon.firearm} onChange={(e) => setWeapon({ ...weapon, firearm: e.target.checked })} />
          銃器
        </label>
        <label className="check">
          <input type="checkbox" checked={weapon.impale} onChange={(e) => setWeapon({ ...weapon, impale: e.target.checked })} />
          貫通
        </label>
        <button
          className="small"
          disabled={!weapon.name.trim()}
          onClick={() => {
            save([...actor.weapons, weapon]);
            setWeapon(empty);
          }}
        >
          追加
        </button>
      </div>
    </details>
  );
}

function Sheet({
  actor,
  state,
  credentials,
  send,
}: {
  actor: Actor;
  state: ProjectedRoomState;
  credentials: Credentials;
  send: Send;
}) {
  const isGm = state.viewer.role === "gm";
  const actorId = actor.actorId;
  const [filter, setFilter] = useState("");
  const [difficulty, setDifficulty] = useState<Difficulty>("regular");
  const [bonus, setBonus] = useState(0);
  const [secret, setSecret] = useState(false);
  const [newSkill, setNewSkill] = useState("");
  const [newValue, setNewValue] = useState("");
  const roll = (skillName: string) => send({ type: "roll:skill", actorId, skillName, difficulty, bonus, secret });
  const patch = (p: Parameters<typeof send>[0] & { type: "actor:patch" }) => send(p);
  const set = (key: "hp" | "maxHp" | "mp" | "san" | "luck" | "mov", value: number) =>
    patch({ type: "actor:patch", actorId, patch: { [key]: value } });
  const key = normalizeSkillName(filter);
  const skills = skillOptions(actor)
    .filter((s) => !STAT_LABELS.some(([, label]) => label === s))
    .filter((s) => (key ? normalizeSkillName(s).includes(key) : true));

  return (
    <div className="sheet">
      <div className="sheet-head">
        {actor.avatarUrl ? <img src={actor.avatarUrl} alt="" /> : <div className="no-avatar">立ち絵なし</div>}
        <div className="grow">
          <h3>{actor.name}</h3>
          <p className="muted">
            DB {actor.db}　ビルド {actor.build}　装甲 {actor.armor}
          </p>
          <ImageButton credentials={credentials} kind="avatar" target={actorId} label="立ち絵を変更" />
        </div>
      </div>

      <div className="vitals">
        <NumberField label="HP" value={actor.hp} max={actor.maxHp} onCommit={(n) => set("hp", n)} />
        <NumberField label="MP" value={actor.mp} onCommit={(n) => set("mp", n)} />
        <NumberField label="SAN" value={actor.san} max={actor.startSan} onCommit={(n) => set("san", n)} />
        <NumberField label="幸運" value={actor.luck} onCommit={(n) => set("luck", n)} />
        <NumberField label="MOV" value={actor.mov} onCommit={(n) => set("mov", n)} />
        {isGm && <NumberField label="最大HP" value={actor.maxHp} onCommit={(n) => set("maxHp", n)} />}
      </div>

      {(actor.statusFlags.length > 0 || actor.effects.length > 0) && (
        <div className="effects">
          {actor.statusFlags.map((flag) => (
            <span key={flag} className="tag alert">
              {flag}
              <button
                aria-label={`${flag}を外す`}
                onClick={() =>
                  send({ type: "actor:patch", actorId, patch: { statusFlags: actor.statusFlags.filter((f) => f !== flag) } })
                }
              >
                ×
              </button>
            </span>
          ))}
          {actor.effects.map((e) => (
            <div key={e.id} className="effect">
              <strong>{e.name}</strong>
              <p className="muted">{e.description}</p>
              <div className="row">
                {e.luckCostToClear !== null && (
                  <button
                    className="small primary"
                    disabled={actor.luck < e.luckCostToClear}
                    onClick={() => send({ type: "actor:clear_effect", actorId, effectId: e.id, payLuck: true })}
                  >
                    幸運{e.luckCostToClear}で踏みとどまる
                  </button>
                )}
                {isGm && (
                  <button
                    className="small"
                    onClick={() => send({ type: "actor:clear_effect", actorId, effectId: e.id, payLuck: false })}
                  >
                    解除
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {state.countermeasureKnown && (
        <label className="check earplugs">
          <input
            type="checkbox"
            checked={actor.earplugs}
            onChange={(e) => send({ type: "actor:earplugs", actorId, on: e.target.checked })}
          />
          簡易耳栓を装着（ノイズへのPOWロールにボーナスダイス）
        </label>
      )}

      <div className="row roll-options">
        <select value={difficulty} onChange={(e) => setDifficulty(e.target.value as Difficulty)} aria-label="難易度">
          {Object.entries(DIFFICULTY_LABELS).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <select value={bonus} onChange={(e) => setBonus(Number(e.target.value))} aria-label="ボーナス・ペナルティダイス">
          {[2, 1, 0, -1, -2].map((n) => (
            <option key={n} value={n}>
              {n === 0 ? "補正なし" : n > 0 ? `ボーナス${n}` : `ペナルティ${-n}`}
            </option>
          ))}
        </select>
        <label className="check">
          <input type="checkbox" checked={secret} onChange={(e) => setSecret(e.target.checked)} />
          秘匿で振る
        </label>
      </div>
      <div className="stat-grid">
        {STAT_LABELS.map(([id, label]) => (
          <button key={id} onClick={() => roll(label)} title={`${label}で判定`}>
            <span>{label}</span>
            {actor.stats[id]}
          </button>
        ))}
        <button onClick={() => roll("幸運")} title="幸運ロール">
          <span>幸運</span>
          {actor.luck}
        </button>
        <button onClick={() => roll("アイデア")} title="アイデアロール">
          <span>アイデア</span>
          {actor.stats.int}
        </button>
      </div>
      <input placeholder="技能を絞り込む" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="技能を絞り込む" />
      <div className="skill-grid">
        {skills.map((s) => (
          <button key={s} className={s in actor.skills ? "trained" : ""} onClick={() => roll(s)} title={`〈${s}〉で判定`}>
            <span>
              {actor.growthChecks.some((g) => normalizeSkillName(g) === normalizeSkillName(s)) && <i title="成長チェック">✓</i>}
              {s}
            </span>
            {getSkillValue(actor, s)}
          </button>
        ))}
      </div>
      <details>
        <summary>技能を追加・修正</summary>
        <div className="row">
          <input list="skill-names" placeholder="技能名" value={newSkill} onChange={(e) => setNewSkill(e.target.value)} aria-label="技能名" />
          <datalist id="skill-names">
            {skillOptions(actor).map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
          <input type="number" min={0} max={999} placeholder="値" value={newValue} onChange={(e) => setNewValue(e.target.value)} aria-label="技能値" />
          <button
            className="small"
            disabled={!newSkill.trim() || newValue === ""}
            onClick={() => {
              send({
                type: "actor:patch",
                actorId,
                patch: { skills: { ...actor.skills, [newSkill.trim()]: Number(newValue) } },
              });
              setNewSkill("");
              setNewValue("");
            }}
          >
            保存
          </button>
        </div>
      </details>
      <WeaponEditor actor={actor} send={send} />
      {!actor.isNpc && <ImportBox actor={actor} send={send} />}
    </div>
  );
}

function PartyRow({ actor }: { actor: ActorView }) {
  const v = actor.vitals;
  return (
    <li className="party">
      <strong>{actor.name}</strong>
      {v && (
        <span className="muted">
          HP {v.hp}/{v.maxHp}　SAN {v.san}　幸運 {v.luck}　DEX {v.dex}　MOV {v.mov}
        </span>
      )}
      {actor.statusFlags.map((f) => (
        <span key={f} className="tag alert">
          {f}
        </span>
      ))}
    </li>
  );
}

function Clues({ clues, onOpen }: { clues: ClueItem[]; onOpen: (c: ClueItem) => void }) {
  if (clues.length === 0) return <p className="muted">まだ資料はありません。</p>;
  return (
    <div className="clue-grid">
      {clues.map((c) => (
        <button key={c.clueId} className={`clue ${c.category}`} onClick={() => onOpen(c)}>
          {c.imageUrl && <img src={c.imageUrl} alt="" />}
          <strong>{c.title}</strong>
          {!c.imageUrl && <span>{c.contentMarkdown.replace(/\*\*/g, "").slice(0, 60)}</span>}
        </button>
      ))}
    </div>
  );
}

function LogLine({ log }: { log: LogEntry }) {
  return (
    <li className={`log ${log.type} ${log.check ? (log.check.success ? "ok" : "ng") : ""}`}>
      <div>
        <strong>{log.senderName}</strong>
        <time>{new Date(log.createdAt).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })}</time>
        {log.visibility.type !== "public" && <span className="tag alert">秘匿</span>}
        {log.check && (
          <b title={LEVEL_LABELS[log.check.level]}>{log.check.roll}</b>
        )}
      </div>
      <p>{log.message}</p>
    </li>
  );
}

function Logs({ state, send, toLocal }: { state: ProjectedRoomState; send: Send; toLocal: (ms: number) => number }) {
  const [text, setText] = useState("");
  const [secret, setSecret] = useState(false);
  const hasFuture = state.logs.some((l) => toLocal(l.createdAt) > Date.now() + 100);
  const now = Math.max(useNow(hasFuture), Date.now());
  const logs = state.logs.filter((l) => toLocal(l.createdAt) <= now + 100);
  const list = useRef<HTMLUListElement>(null);
  const lastId = logs.at(-1)?.logId;
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [lastId]);

  const submit = () => {
    const value = text.trim();
    if (!value) return;
    // 「1d100」のようなダイス式だけの発言は、そのまま振る
    if (/^[+-]?(\d{0,2}d\d{1,4})([+-](\d{0,2}d\d{1,4}|\d{1,4}))*$/i.test(value.normalize("NFKC"))) {
      send({ type: "roll:expr", expr: value, secret });
    } else {
      send({ type: "chat:send", message: value, isSecretToGm: secret });
    }
    setText("");
  };

  return (
    <div className="logs">
      <ul ref={list} className="plain" aria-live="polite">
        {logs.map((l) => (
          <LogLine key={l.logId} log={l} />
        ))}
      </ul>
      <form
        className="chat"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input placeholder="発言、または 2d6+1" value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} aria-label="チャット" />
        <button className="primary">送信</button>
        <label className="check">
          <input type="checkbox" checked={secret} onChange={(e) => setSecret(e.target.checked)} />
          {state.viewer.role === "gm" ? "GMだけのメモ" : "GMだけに送る"}
        </label>
      </form>
    </div>
  );
}

type Tab = "sheet" | "clues" | "log";

export function SidePanel({
  state,
  credentials,
  send,
  toLocal,
}: {
  state: ProjectedRoomState;
  credentials: Credentials;
  send: Send;
  toLocal: (ms: number) => number;
}) {
  const isGm = state.viewer.role === "gm";
  const [tab, setTab] = useState<Tab>(isGm ? "log" : "sheet");
  const [openClue, setOpenClue] = useState<string | null>(null);
  const [sheetId, setSheetId] = useState("");
  const sheets = state.actors.map((a) => a.detail).filter((a): a is Actor => a !== null);
  const sheet = sheets.find((a) => a.actorId === sheetId) ?? sheets.find((a) => !a.isNpc) ?? sheets[0];
  const shownClues = isGm ? state.clues.filter((c) => c.unlockedFor.type !== "gm_only") : state.clues;
  const clue = state.clues.find((c) => c.clueId === openClue);

  useEffect(() => {
    if (!openClue) return;
    const close = (e: KeyboardEvent) => e.key === "Escape" && setOpenClue(null);
    addEventListener("keydown", close);
    return () => removeEventListener("keydown", close);
  }, [openClue]);

  // 新しく公開された資料があれば印を付ける
  const [seen, setSeen] = useState<number | null>(null);
  useEffect(() => {
    if (seen === null || tab === "clues") setSeen(shownClues.length);
  }, [tab, shownClues.length, seen]);

  return (
    <aside className="side">
      <nav className="tabs" role="tablist">
        {(
          [
            ["sheet", "シート"],
            ["clues", `資料${seen !== null && shownClues.length > seen ? " ●" : ""}`],
            ["log", "ログ"],
          ] as const
        ).map(([id, label]) => (
          <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </nav>
      <div className="side-body">
        {tab === "sheet" && (
          <>
            {sheets.length > 1 && (
              <select value={sheet?.actorId} onChange={(e) => setSheetId(e.target.value)} aria-label="表示するシート">
                {sheets.map((a) => (
                  <option key={a.actorId} value={a.actorId}>
                    {a.name}
                  </option>
                ))}
              </select>
            )}
            {sheet && <Sheet key={sheet.actorId} actor={sheet} state={state} credentials={credentials} send={send} />}
            <h4>探索者たち</h4>
            <ul className="plain">
              {state.actors
                .filter((a) => !a.isNpc)
                .map((a) => (
                  <PartyRow key={a.actorId} actor={a} />
                ))}
            </ul>
          </>
        )}
        {tab === "clues" && <Clues clues={shownClues} onOpen={(c) => setOpenClue(c.clueId)} />}
        {tab === "log" && <Logs state={state} send={send} toLocal={toLocal} />}
      </div>
      {clue && (
        <div className="lightbox" role="dialog" aria-label={clue.title} onClick={() => setOpenClue(null)}>
          <article onClick={(e) => e.stopPropagation()}>
            <h2>{clue.title}</h2>
            {clue.imageUrl && <img src={clue.imageUrl} alt="" />}
            <RichText text={clue.contentMarkdown} />
            <button onClick={() => setOpenClue(null)}>閉じる</button>
          </article>
        </div>
      )}
    </aside>
  );
}

export function FinalChoice({ state, send }: { state: ProjectedRoomState; send: Send }) {
  const { finalChoice } = state.session;
  if (!finalChoice.open && !finalChoice.result) return null;
  const mine = finalChoice.votes[state.viewer.playerId] ?? {};
  const isGm = state.viewer.role === "gm";
  return (
    <section className="final-choice" aria-label="最終選択">
      <h2>{finalChoice.result ? "決断" : "最終選択"}</h2>
      {state.choiceItems.map((item) => {
        const result = finalChoice.result?.[item.id];
        const count = (vote: string) => Object.values(finalChoice.votes).filter((v) => v[item.id] === vote).length;
        return (
          <div key={item.id} className="choice-item">
            <strong>{item.label}</strong>
            {result ? (
              <span className="tag">{result === "keep" ? "持ち帰る" : "海へ投棄する"}</span>
            ) : isGm ? (
              <span className="muted">
                持ち帰る {count("keep")} ／ 投棄 {count("discard")}
              </span>
            ) : (
              <div className="row">
                {(["keep", "discard"] as const).map((vote) => (
                  <button
                    key={vote}
                    className={mine[item.id] === vote ? "primary" : ""}
                    aria-pressed={mine[item.id] === vote}
                    onClick={() => send({ type: "choice:vote", itemId: item.id, vote })}
                  >
                    {vote === "keep" ? "持ち帰る" : "海へ投棄する"}
                  </button>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </section>
  );
}
