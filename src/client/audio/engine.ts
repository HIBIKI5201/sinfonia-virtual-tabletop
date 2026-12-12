import type { AudioState, FxSequence } from "../../shared/types";

/**
 * 音源ファイルを使わず、Web Audio API だけで BGM・環境音・SE を合成する。
 * 曲は「開始時刻から n ステップ目」で決まるので、全員の端末で同じ位置が鳴る。
 */

type Out = AudioNode;
type Play = (step: number, time: number, out: Out) => void;
interface Track {
  /** 1ステップの秒数 */
  step: number;
  play: Play;
  /** 鳴りっぱなしの音。停止関数を返す */
  bed?: (time: number, out: Out) => () => void;
}

export const BGM_LABELS: Record<string, string> = {
  piano: "静かなピアノ",
  drone: "低音ドローン",
  ash: "冷たいアンビエント",
  cello: "張り詰めたチェロ",
  chase: "緊迫チェイス（BPM128）",
  strings: "切迫ストリングス",
  epilogue: "単音ピアノ",
  gentle_piano: "穏やかなピアノ曲",
};

export const AMBIENT_LABELS: Record<string, string> = {
  sea: "波音",
  wind: "夜の風",
  embers: "残り火",
  drips: "水滴",
  forest: "森のざわめき・息遣い",
  engine: "船のアイドリング",
  radio: "無線ノイズ",
};

export const SE_LABELS: Record<string, string> = {
  foghorn: "霧笛",
  engine_stop: "エンジン停止",
  door: "鉄扉",
  gunfire_far: "遠距離連射",
  sniper: "狙撃",
  mortar: "迫撃砲",
  radio: "無線ノイズ",
  tinnitus: "高周波",
  discord: "不協和音コード",
  heartbeat: "心音",
  pulse: "電子パルス",
  searchlight: "サーチライト",
  footsteps: "足音",
  paper: "紙音",
  piano_note: "ピアノ単音",
};

const midi = (n: number) => 440 * 2 ** ((n - 69) / 12);
/** 端末間で同じ結果になる擬似乱数 0〜1 */
const hash = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

class Channel {
  private current: { key: string; gain: GainNode; stopAt: number; track: Track; t0: number; next: number; endBed?: () => void }[] = [];

  constructor(
    private readonly ctx: AudioContext,
    readonly bus: GainNode
  ) {}

  /** t0 は曲の頭の AudioContext 時刻（過去なら途中から鳴らす） */
  set(key: string, track: Track | null, t0: number): void {
    const now = this.ctx.currentTime;
    const latest = this.current.at(-1);
    if (latest?.key === key && latest.stopAt === Infinity) return;
    const change = Math.max(now, t0);
    for (const old of this.current) {
      if (old.stopAt !== Infinity) continue;
      old.stopAt = change + 1.2;
      old.gain.gain.setValueAtTime(1, change);
      old.gain.gain.linearRampToValueAtTime(0, change + 1.2);
    }
    if (!track) return;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0, change);
    gain.gain.linearRampToValueAtTime(1, change + 0.4);
    gain.connect(this.bus);
    this.current.push({
      key,
      gain,
      stopAt: Infinity,
      track,
      t0,
      next: Math.max(0, Math.ceil((now - t0) / track.step)),
      endBed: track.bed?.(change, gain),
    });
  }

  tick(horizon: number): void {
    const now = this.ctx.currentTime;
    for (const t of this.current) {
      // タブが裏に回って遅れた分はまとめて鳴らさず読み飛ばす
      t.next = Math.max(t.next, Math.ceil((now - t.t0) / t.track.step - 0.05));
      for (; t.t0 + t.next * t.track.step < Math.min(now + horizon, t.stopAt); t.next++) {
        t.track.play(t.next, Math.max(now, t.t0 + t.next * t.track.step), t.gain);
      }
    }
    this.current = this.current.filter((t) => {
      if (now < t.stopAt + 3) return true;
      t.endBed?.();
      t.gain.disconnect();
      return false;
    });
  }
}

export class AudioEngine {
  private readonly ctx = new AudioContext();
  private readonly master = this.ctx.createGain();
  /** 完全無音マクロ用。全トラックがここを通る */
  private readonly mute = this.ctx.createGain();
  private readonly buses: Record<keyof AudioState["volumes"], GainNode>;
  private readonly channels: Record<"bgm" | "ambient" | "metronome", Channel>;
  private readonly noise: AudioBuffer;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor() {
    const { ctx } = this;
    const limiter = ctx.createDynamicsCompressor();
    this.mute.connect(this.master).connect(limiter).connect(ctx.destination);
    const bus = () => {
      const gain = ctx.createGain();
      gain.connect(this.mute);
      return gain;
    };
    this.buses = { bgm: bus(), ambient: bus(), metronome: bus(), se: bus() };
    this.channels = {
      bgm: new Channel(ctx, this.buses.bgm),
      ambient: new Channel(ctx, this.buses.ambient),
      metronome: new Channel(ctx, this.buses.metronome),
    };
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    this.timer = setInterval(() => {
      if (ctx.state === "running") for (const c of Object.values(this.channels)) c.tick(0.7);
    }, 150);
  }

  get running(): boolean {
    return this.ctx.state === "running";
  }

  /** ブラウザの自動再生制限のため、クリックなどの操作から呼ぶ */
  resume(): Promise<void> {
    return this.ctx.resume();
  }

  dispose(): void {
    clearInterval(this.timer);
    void this.ctx.close();
  }

  setMaster(volume: number): void {
    this.master.gain.setTargetAtTime(volume, this.ctx.currentTime, 0.05);
  }

  private at(localMs: number): number {
    return this.ctx.currentTime + (localMs - Date.now()) / 1000;
  }

  sync(audio: AudioState, toLocal: (serverMs: number) => number): void {
    for (const key of ["bgm", "ambient", "metronome", "se"] as const) {
      this.buses[key].gain.setTargetAtTime(audio.volumes[key], this.ctx.currentTime, 0.1);
    }
    const apply = (channel: "bgm" | "ambient", tracks: Record<string, Track>) => {
      const cue = audio[channel];
      const t0 = cue ? this.at(toLocal(cue.startedAt)) : this.ctx.currentTime;
      this.channels[channel].set(cue ? `${cue.id}@${cue.startedAt}` : "", (cue && tracks[cue.id]) ?? null, t0);
    };
    apply("bgm", this.bgmTracks);
    apply("ambient", this.ambientTracks);
    const m = audio.metronome;
    this.channels.metronome.set(
      m ? `${m.bpm}@${m.startedAt}` : "",
      m && m.bpm > 0 ? { step: 60 / m.bpm, play: (n, t, out) => this.tick(t, n % 4 === 0, out) } : null,
      m ? this.at(toLocal(m.startedAt)) : this.ctx.currentTime
    );
  }

  playFx(fx: FxSequence, toLocal: (serverMs: number) => number): void {
    if (!this.running) return;
    const start = this.at(toLocal(fx.startAt));
    for (const step of fx.steps) {
      const time = Math.max(this.ctx.currentTime, start + step.at / 1000);
      if (step.kind === "se") this.se[step.id]?.(time, this.buses.se);
      if (step.kind === "silence") {
        this.mute.gain.setValueAtTime(0, time);
        this.mute.gain.setValueAtTime(1, time + step.ms / 1000);
      }
    }
  }

  // ---------- 音色 ----------

  private tone(
    time: number,
    out: Out,
    o: { freq: number; to?: number; type?: OscillatorType; attack?: number; dur: number; vol: number; cutoff?: number; detune?: number }
  ): void {
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = o.type ?? "sine";
    osc.detune.value = o.detune ?? 0;
    osc.frequency.setValueAtTime(o.freq, time);
    if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, time + o.dur);
    const attack = o.attack ?? 0.005;
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(o.vol, time + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + Math.max(o.dur, attack + 0.02));
    if (o.cutoff) {
      const filter = this.ctx.createBiquadFilter();
      filter.frequency.value = o.cutoff;
      osc.connect(filter).connect(gain);
    } else {
      osc.connect(gain);
    }
    gain.connect(out);
    osc.start(time);
    osc.stop(time + o.dur + 0.1);
  }

  private burst(
    time: number,
    out: Out,
    o: { freq: number; q?: number; type?: BiquadFilterType; attack?: number; dur: number; vol: number; to?: number }
  ): void {
    const src = this.ctx.createBufferSource();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();
    src.buffer = this.noise;
    src.loop = true;
    filter.type = o.type ?? "lowpass";
    filter.Q.value = o.q ?? 0.7;
    filter.frequency.setValueAtTime(o.freq, time);
    if (o.to) filter.frequency.exponentialRampToValueAtTime(o.to, time + o.dur);
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(o.vol, time + (o.attack ?? 0.003));
    gain.gain.exponentialRampToValueAtTime(0.0001, time + o.dur);
    src.connect(filter).connect(gain).connect(out);
    src.start(time, Math.random() * 3);
    src.stop(time + o.dur + 0.1);
  }

  private piano(note: number, time: number, vol: number, out: Out, dur = 3.5): void {
    const f = midi(note);
    this.tone(time, out, { freq: f, type: "triangle", dur, vol });
    this.tone(time, out, { freq: f * 2.001, dur: dur * 0.6, vol: vol * 0.35 });
    this.tone(time, out, { freq: f * 4.01, dur: dur * 0.25, vol: vol * 0.12 });
  }

  private bowed(note: number, time: number, dur: number, vol: number, out: Out, cutoff = 900): void {
    for (const detune of [-7, 6]) {
      this.tone(time, out, { freq: midi(note), type: "sawtooth", detune, attack: dur * 0.35, dur, vol: vol / 2, cutoff });
    }
  }

  private tick(time: number, accent: boolean, out: Out): void {
    this.tone(time, out, { freq: accent ? 190 : 150, to: 70, dur: 0.12, vol: 0.9 });
    this.burst(time, out, { freq: 1800, type: "bandpass", q: 6, dur: 0.05, vol: 0.5 });
  }

  private noiseBed(time: number, out: Out, o: { freq: number; type?: BiquadFilterType; vol: number; lfo: number; depth: number }) {
    const src = this.ctx.createBufferSource();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();
    const lfo = this.ctx.createOscillator();
    const depth = this.ctx.createGain();
    src.buffer = this.noise;
    src.loop = true;
    filter.type = o.type ?? "lowpass";
    filter.frequency.value = o.freq;
    gain.gain.value = o.vol;
    lfo.frequency.value = o.lfo;
    depth.gain.value = o.vol * o.depth;
    lfo.connect(depth).connect(gain.gain);
    src.connect(filter).connect(gain).connect(out);
    src.start(time);
    lfo.start(time);
    return () => {
      src.stop();
      lfo.stop();
    };
  }

  // ---------- 曲 ----------

  private readonly bgmTracks: Record<string, Track> = {
    piano: {
      step: 60 / 65,
      play: (n, t, out) => {
        const bars = [
          [38, 62, 65, 69],
          [34, 58, 62, 65],
          [43, 58, 62, 67],
          [33, 57, 61, 64],
        ];
        const chord = bars[Math.floor(n / 8) % 4];
        const beat = n % 8;
        if (beat === 0) this.bowed(chord[0], t, 7, 0.16, out, 300);
        const pattern = [1, 2, 3, 2, -1, 3, 2, -1];
        if (pattern[beat] >= 0) this.piano(chord[pattern[beat]] + (beat === 5 ? 12 : 0), t, beat === 0 ? 0.24 : 0.15, out);
      },
    },
    drone: {
      step: 5,
      play: (n, t, out) => {
        this.bowed(26, t, 8, 0.4, out, 180);
        this.bowed(n % 3 === 2 ? 34 : 33, t, 8, 0.14, out, 260);
      },
    },
    ash: {
      step: 6,
      play: (n, t, out) => {
        const chord = [[50, 57, 64], [50, 58, 65], [48, 55, 63], [46, 57, 62]][n % 4];
        for (const note of chord) this.tone(t, out, { freq: midi(note), attack: 2.8, dur: 9, vol: 0.09 });
        this.tone(t + 2, out, { freq: midi(chord[2] + 24), attack: 1.5, dur: 5, vol: 0.02 });
      },
    },
    cello: {
      step: 2.5,
      play: (n, t, out) => {
        this.bowed([38, 38, 39, 38, 36, 37, 38, 33][n % 8], t, 3.4, 0.36, out, 620);
        if (n % 4 === 3) this.bowed(50, t, 2.6, 0.08, out, 1400);
      },
    },
    chase: {
      step: 60 / 128 / 2,
      play: (n, t, out) => {
        const root = [38, 38, 41, 36][Math.floor(n / 16) % 4];
        if (n % 2 === 0) {
          this.tone(t, out, { freq: 150, to: 42, dur: 0.22, vol: 0.75 });
          this.burst(t, out, { freq: 3000, type: "highpass", dur: 0.02, vol: 0.1 });
        }
        this.tone(t, out, { freq: midi(root), type: "sawtooth", dur: 0.2, vol: 0.2, cutoff: 700 });
        if (n % 4 === 2) this.burst(t, out, { freq: 1800, type: "bandpass", dur: 0.14, vol: 0.28 });
        const riff = [12, -1, 15, 12, -1, 19, 18, -1];
        if (riff[n % 8] >= 0) {
          this.tone(t, out, { freq: midi(root + riff[n % 8] + 12), type: "sawtooth", attack: 0.02, dur: 0.24, vol: 0.09, cutoff: 2400 });
        }
      },
    },
    strings: {
      step: 60 / 96 / 2,
      play: (n, t, out) => {
        const chord = [[50, 57, 65], [48, 55, 64], [46, 53, 62], [45, 52, 61]][Math.floor(n / 16) % 4];
        for (const note of chord) {
          this.tone(t, out, { freq: midi(note), type: "sawtooth", attack: 0.03, dur: 0.3, vol: n % 4 === 0 ? 0.09 : 0.05, cutoff: 1500 });
        }
        if (n % 4 === 0) this.tone(t, out, { freq: midi(chord[0] - 12), dur: 0.5, vol: 0.28 });
      },
    },
    epilogue: {
      step: 2.4,
      play: (n, t, out) => {
        const note = [69, 65, -1, 62, 64, -1, 57, -1][n % 8];
        if (note >= 0) this.piano(note, t, 0.22, out, 5);
      },
    },
    gentle_piano: {
      step: 60 / 76,
      play: (n, t, out) => {
        const bars = [
          [41, 60, 65, 69],
          [36, 60, 64, 67],
          [38, 57, 62, 65],
          [34, 58, 62, 65],
        ];
        const bar = Math.floor(n / 3);
        const chord = bars[bar % 4];
        const melody = [72, -1, 69, 67, -1, -1, 65, 67, 69, 70, 69, 65];
        if (n % 3 === 0) this.piano(chord[0], t, 0.2, out, 4);
        else for (const note of chord.slice(1, 3)) this.piano(note, t, 0.07, out, 2);
        if (bar % 8 >= 4 && melody[n % 12] >= 0) this.piano(melody[n % 12], t, 0.2, out, 3.5);
      },
    },
  };

  private readonly ambientTracks: Record<string, Track> = {
    sea: {
      step: 21,
      play: (n, t, out) => {
        if (n % 2 === 1) this.horn(t, out, 0.1);
      },
      bed: (t, out) => {
        const stops = [
          this.noiseBed(t, out, { freq: 520, vol: 0.2, lfo: 0.11, depth: 0.7 }),
          this.noiseBed(t, out, { freq: 1600, type: "bandpass", vol: 0.04, lfo: 0.17, depth: 0.9 }),
        ];
        return () => stops.forEach((stop) => stop());
      },
    },
    wind: {
      step: 60,
      play: () => {},
      bed: (t, out) => this.noiseBed(t, out, { freq: 380, type: "bandpass", vol: 0.45, lfo: 0.07, depth: 0.7 }),
    },
    embers: {
      step: 0.17,
      play: (n, t, out) => {
        if (hash(n) > 0.62) {
          this.burst(t + hash(n + 9) * 0.1, out, { freq: 1500 + hash(n + 3) * 4000, type: "bandpass", q: 3, dur: 0.03, vol: 0.05 + hash(n + 5) * 0.4 });
        }
      },
      bed: (t, out) => this.noiseBed(t, out, { freq: 240, vol: 0.14, lfo: 0.2, depth: 0.5 }),
    },
    drips: {
      step: 1.3,
      play: (n, t, out) => {
        if (hash(n) < 0.45) return;
        const f = 900 + hash(n + 1) * 900;
        for (const [delay, vol] of [[0, 0.2], [0.18, 0.07], [0.38, 0.03]]) {
          this.tone(t + delay, out, { freq: f, to: f * 1.5, dur: 0.09, vol });
        }
      },
      bed: (t, out) => this.noiseBed(t, out, { freq: 110, vol: 0.35, lfo: 0.05, depth: 0.3 }),
    },
    forest: {
      step: 0.34,
      play: (n, t, out) => {
        this.burst(t, out, { freq: 420, dur: 0.11, vol: 0.28 });
        if (n % 4 < 2) this.burst(t, out, { freq: n % 4 === 0 ? 1200 : 850, type: "bandpass", q: 2, attack: 0.1, dur: 0.32, vol: 0.14 });
      },
      bed: (t, out) => this.noiseBed(t, out, { freq: 600, type: "bandpass", vol: 0.12, lfo: 0.13, depth: 0.8 }),
    },
    engine: {
      step: 0.13,
      play: (n, t, out) => this.tone(t, out, { freq: n % 2 ? 46 : 52, type: "triangle", dur: 0.13, vol: 0.5 }),
      bed: (t, out) => this.noiseBed(t, out, { freq: 400, vol: 0.14, lfo: 0.12, depth: 0.7 }),
    },
    radio: {
      step: 0.5,
      play: (n, t, out) => {
        if (hash(n) > 0.7) this.tone(t, out, { freq: 700 + hash(n + 2) * 1400, dur: 0.12, vol: 0.03 });
      },
      bed: (t, out) => this.noiseBed(t, out, { freq: 2200, type: "bandpass", vol: 0.1, lfo: 0.9, depth: 0.8 }),
    },
  };

  private horn(time: number, out: Out, vol: number): void {
    for (const f of [87, 110, 131]) {
      this.tone(time, out, { freq: f, type: "sawtooth", attack: 0.5, dur: 4, vol, cutoff: 320 });
    }
  }

  private shot(time: number, out: Out, vol: number, cutoff: number): void {
    this.burst(time, out, { freq: cutoff, to: 200, dur: 0.35, vol });
    this.burst(time + 0.18, out, { freq: cutoff / 2, to: 120, dur: 0.9, vol: vol * 0.25 });
  }

  readonly se: Record<string, (time: number, out: Out) => void> = {
    foghorn: (t, out) => this.horn(t, out, 0.3),
    engine_stop: (t, out) => {
      for (let i = 0; i < 12; i++) this.tone(t + i * (0.12 + i * 0.012), out, { freq: 60 - i * 2, type: "triangle", dur: 0.2, vol: 0.6 - i * 0.04 });
    },
    door: (t, out) => {
      this.tone(t, out, { freq: 95, to: 45, dur: 0.6, vol: 0.9 });
      this.burst(t, out, { freq: 900, dur: 0.25, vol: 0.6 });
      for (const f of [310, 467, 741]) this.tone(t, out, { freq: f, dur: 1.2, vol: 0.06 });
    },
    gunfire_far: (t, out) => {
      for (const d of [0, 0.1, 0.2, 0.3, 0.75, 0.85, 0.95, 1.5, 1.6]) this.shot(t + d, out, 0.4, 1100);
    },
    sniper: (t, out) => {
      this.burst(t, out, { freq: 6000, type: "highpass", dur: 0.05, vol: 0.5 });
      this.shot(t + 0.02, out, 0.9, 3000);
      this.burst(t + 0.4, out, { freq: 500, dur: 1.6, vol: 0.18 });
    },
    mortar: (t, out) => {
      this.tone(t, out, { freq: 1900, to: 500, attack: 0.3, dur: 0.9, vol: 0.1 });
      this.burst(t + 0.9, out, { freq: 2600, to: 60, dur: 2.4, vol: 1.2 });
      this.tone(t + 0.9, out, { freq: 90, to: 24, dur: 1.8, vol: 1.1 });
    },
    radio: (t, out) => {
      this.tone(t, out, { freq: 1250, type: "square", dur: 0.08, vol: 0.12 });
      this.burst(t + 0.1, out, { freq: 1900, type: "bandpass", q: 1.2, attack: 0.05, dur: 3, vol: 0.35 });
      for (let i = 0; i < 14; i++) this.burst(t + 0.2 + i * 0.2, out, { freq: 900 + hash(i) * 1500, type: "bandpass", q: 5, dur: 0.14, vol: 0.4 });
    },
    tinnitus: (t, out) => {
      this.tone(t, out, { freq: 6200, attack: 0.5, dur: 2, vol: 0.07 });
      this.tone(t, out, { freq: 6290, attack: 0.6, dur: 2, vol: 0.05 });
    },
    discord: (t, out) => {
      for (const n of [38, 39, 44, 45, 51, 56]) this.tone(t, out, { freq: midi(n), type: "sawtooth", attack: 0.08, dur: 2.6, vol: 0.12, cutoff: 1300 });
    },
    heartbeat: (t, out) => {
      for (let i = 0; i < 5; i++) {
        this.tone(t + i * 0.95, out, { freq: 62, to: 34, dur: 0.22, vol: 1 });
        this.tone(t + i * 0.95 + 0.28, out, { freq: 54, to: 30, dur: 0.2, vol: 0.7 });
      }
    },
    pulse: (t, out) => {
      for (let i = 0; i < 6; i++) this.tone(t + i * 0.5, out, { freq: 1760, dur: 0.06, vol: 0.1 });
    },
    searchlight: (t, out) => {
      this.burst(t, out, { freq: 2400, dur: 0.06, vol: 0.8 });
      this.tone(t + 0.05, out, { freq: 100, type: "sawtooth", attack: 0.2, dur: 1.8, vol: 0.1, cutoff: 500 });
    },
    footsteps: (t, out) => {
      for (let i = 0; i < 9; i++) {
        this.burst(t + i * 0.29, out, { freq: i % 2 ? 520 : 440, dur: 0.1, vol: 0.5 });
        this.tone(t + i * 0.29, out, { freq: 90, to: 50, dur: 0.08, vol: 0.3 });
      }
    },
    paper: (t, out) => {
      this.burst(t, out, { freq: 3600, type: "highpass", attack: 0.06, dur: 0.22, vol: 0.16 });
      this.burst(t + 0.2, out, { freq: 4600, type: "highpass", attack: 0.04, dur: 0.16, vol: 0.1 });
    },
    piano_note: (t, out) => {
      this.piano(38, t, 0.4, out, 7);
      this.piano(50, t, 0.18, out, 6);
    },
  };
}
