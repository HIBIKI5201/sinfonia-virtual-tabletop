import { memo, useEffect, useRef, type ReactNode } from "react";

/** 背景画像が未設定のシーンで使う、手描きシルエット風の SVG。GM はシーンごとに画像へ差し替えられる */
const SCENES: Record<string, { sky: [string, string]; art: ReactNode }> = {
  port: {
    sky: ["#39444d", "#14181c"],
    art: (
      <>
        <path d="M0 610H1600V900H0Z" fill="#12181d" />
        <g stroke="#2a3942" strokeWidth="2">
          <path d="M0 660H500M620 690H1200M300 740H900M1000 770H1600M100 820H700" />
        </g>
        <g fill="#0d1114">
          <path d="M1130 610V250h24v-60h330v26h-300v34h24v360h-30V290h-18v320z" />
          <path d="M1440 216v130h-6V216zM1410 346h60v36h-60z" />
          <path d="M0 620V420h180v-60h210v60h90v200z" />
          <path d="M560 620l36-54h300l50 54z M640 566v-70h120v70z M690 496v-66h10v66z" />
        </g>
        <g fill="#d8b978" opacity=".55">
          <path d="M52 470h26v30H52zM112 470h26v30h-26zM236 410h22v30h-22z" />
          <circle cx="695" cy="424" r="5" />
        </g>
      </>
    ),
  },
  lodging: {
    sky: ["#20262d", "#0c0e11"],
    art: (
      <>
        <path d="M0 0H1600V900H0Z" fill="#15181c" />
        <path d="M880 130h470v400H880z" fill="#3b2b23" />
        <path d="M880 130h470v250q-120-70-230-30T880 360z" fill="#262b31" />
        <ellipse cx="1120" cy="430" rx="230" ry="70" fill="#a2542a" opacity=".45" />
        <g fill="#0c0e10">
          <path d="M1108 130h14v400h-14zM880 320h470v12H880zM860 112h510v18H860zM860 530h510v22H860z" />
          <path d="M0 700H1600V900H0Z" />
          <path d="M140 620h420v34H140zM160 654h24v90h-24zM516 654h24v90h-24z" />
          <path d="M280 560h130v60H280zM396 500h5v62h-5z" />
        </g>
        <circle cx="306" cy="588" r="6" fill="#00d1ff" opacity=".7" />
      </>
    ),
  },
  ruins: {
    sky: ["#3c3f42", "#15171a"],
    art: (
      <>
        <path d="M0 640Q400 590 800 640T1600 620V900H0Z" fill="#15171a" />
        <g fill="#0a0b0c">
          <path d="M420 660V330l40-50 34 60 50-96 40 110 60-40v346z" />
          <path d="M900 660V420l60-40 24 70 70-120 46 90 60-30v270z" />
          <path d="M300 660l300-250 12 14-280 240zM820 660l260-200 10 14-240 190z" />
          <path d="M1290 640V500l70-44 74 44v140z" />
        </g>
        <path d="M520 470h44v70h-44zM1004 520h40v60h-40z" fill="#25282c" />
        <g fill="#c4592a">
          <circle cx="500" cy="650" r="4" />
          <circle cx="640" cy="664" r="3" />
          <circle cx="980" cy="652" r="4" />
          <circle cx="1090" cy="662" r="3" />
        </g>
        <g stroke="#34383c" strokeWidth="26" opacity=".5" fill="none">
          <path d="M560 320q60-90 0-170t40-150M1040 380q-60-100 10-190t-20-190" />
        </g>
      </>
    ),
  },
  bunker: {
    sky: ["#23282a", "#0a0c0d"],
    art: (
      <>
        <path d="M0 0H1600L1180 260H420Z" fill="#1a1e20" />
        <path d="M0 900H1600L1180 600H420Z" fill="#101314" />
        <path d="M0 0L420 260V600L0 900Z" fill="#15191a" />
        <path d="M1600 0L1180 260V600L1600 900Z" fill="#15191a" />
        <path d="M420 260H1180V600H420Z" fill="#1f2425" />
        <path d="M690 330h220v270H690z" fill="#0b0d0e" stroke="#3a4244" strokeWidth="10" />
        <circle cx="876" cy="470" r="20" fill="none" stroke="#3a4244" strokeWidth="6" />
        <path d="M0 180L420 330M0 240L420 350M1600 180L1180 330" stroke="#2d3436" strokeWidth="14" />
        <path d="M796 0h8v210h-8z" fill="#0b0d0e" />
        <circle cx="800" cy="222" r="14" fill="#d9c58b" />
        <path d="M800 222L470 620H1130Z" fill="#d9c58b" opacity=".07" />
      </>
    ),
  },
  forest: {
    sky: ["#59646a", "#1b2124"],
    art: (
      <>
        <g fill="#3a4448" opacity=".7">
          {[60, 210, 340, 500, 690, 860, 1010, 1180, 1330, 1490].map((x, i) => (
            <path key={x} d={`M${x} 700V${120 + (i % 3) * 60}l10-40 10 40V700z M${x + 10} ${130 + (i % 3) * 60}l70 190h-140z M${x + 10} ${240 + (i % 3) * 60}l90 230h-180z`} />
          ))}
        </g>
        <g fill="#14191b">
          {[-40, 150, 420, 1120, 1390, 1540].map((x, i) => (
            <path key={x} d={`M${x} 900V0h${34 + (i % 2) * 14}V900z M${x} 260l-120 60v-14l120-70z M${x + 34} 190l130 70v-16l-130-80z M${x} 450l-90 40v-12l90-50z`} />
          ))}
          <path d="M0 760Q500 700 800 740T1600 740V900H0Z" />
        </g>
        <path d="M700 900Q790 780 800 735Q830 790 960 900Z" fill="#2b3336" />
      </>
    ),
  },
  pier: {
    sky: ["#2b353d", "#0b0e11"],
    art: (
      <>
        <path d="M0 560H1600V900H0Z" fill="#0d1216" />
        <path d="M0 640H1040L1600 900H0Z" fill="#191f23" />
        <g fill="#080a0c">
          <path d="M120 640V480h22v160zM420 640V480h22v160zM720 640V490h22v150z" />
          <path d="M980 600l40-70h320l60 70-30 50H1010zM1090 530v-90h150v90zM1150 440v-90h10v90z" />
          <path d="M0 560V380h90v180z" />
        </g>
        <path d="M60 400L900 250V150Z" fill="#cfe6ee" opacity=".1" />
        <g stroke="#27333b" strokeWidth="2">
          <path d="M1080 700H1500M1200 760H1600M1380 820H1600" />
        </g>
      </>
    ),
  },
  home: {
    sky: ["#8c9499", "#4b5357"],
    art: (
      <>
        <circle cx="1120" cy="330" r="60" fill="#d8d3c2" opacity=".6" />
        <path d="M0 520H1600V900H0Z" fill="#3a4449" />
        <path d="M0 520Q240 440 520 520Z" fill="#2c3438" />
        <g stroke="#5b676d" strokeWidth="2">
          <path d="M900 560H1340M780 600H1500M300 640H900" />
        </g>
        <path d="M0 780Q600 690 1600 800V900H0Z" fill="#242a2d" />
        <path d="M400 300q20-18 40 0q20-18 40 0M560 250q14-12 28 0q14-12 28 0" fill="none" stroke="#2c3438" strokeWidth="5" />
      </>
    ),
  },
};

export const Backdrop = memo(function Backdrop({ kind, url }: { kind: string; url: string | null }) {
  if (url) return <img className="backdrop" src={url} alt="" draggable={false} />;
  const scene = SCENES[kind] ?? SCENES.home;
  return (
    <svg className="backdrop" viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={scene.sky[0]} />
          <stop offset="1" stopColor={scene.sky[1]} />
        </linearGradient>
      </defs>
      <rect width="1600" height="900" fill="url(#sky)" />
      {scene.art}
    </svg>
  );
});

/** ゆっくり流れる濃霧。低解像度の Canvas を引き伸ばして負荷を抑える */
export const Fog = memo(function Fog({ density, calm }: { density: number; calm: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const puffs = Array.from({ length: 18 }, (_, i) => ({
      x: Math.random() * 320,
      y: 30 + Math.random() * 150,
      r: 40 + Math.random() * 60,
      v: (i % 2 ? 1 : 0.6) * (2 + Math.random() * 3),
    }));
    let frame = 0;
    let last = 0;
    const draw = (now: number) => {
      if (!calm) frame = requestAnimationFrame(draw);
      if (now - last < 66) return;
      const dt = last ? Math.min(0.2, (now - last) / 1000) : 0;
      last = now;
      ctx.clearRect(0, 0, 320, 180);
      for (const p of puffs) {
        p.x += p.v * dt;
        if (p.x - p.r > 320) p.x = -p.r;
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r);
        g.addColorStop(0, "rgba(200,208,212,.2)");
        g.addColorStop(1, "rgba(200,208,212,0)");
        ctx.fillStyle = g;
        ctx.fillRect(p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
      }
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [calm]);
  return <canvas ref={ref} className="fog" width={320} height={180} style={{ opacity: density }} aria-hidden="true" />;
});
