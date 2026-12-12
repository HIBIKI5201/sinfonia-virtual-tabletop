import { existsSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const VIRTUAL_ID = "virtual:scenario";

/**
 * シナリオ本文はネタバレなので公開リポジトリに含めない。
 * 優先順: 環境変数 SCENARIO_B64（CI） → scenario/private.json（手元） → scenario/sample.json
 * Worker 側だけが import し、クライアントのバンドルには入れない。
 */
function scenarioPlugin(): Plugin {
  return {
    name: "scenario",
    resolveId(id) {
      return id === VIRTUAL_ID ? `\0${VIRTUAL_ID}` : null;
    },
    load(id) {
      if (id !== `\0${VIRTUAL_ID}`) return null;
      let source = "sample";
      let text: string;
      if (process.env.SCENARIO_B64) {
        source = "SCENARIO_B64";
        text = gunzipSync(Buffer.from(process.env.SCENARIO_B64, "base64")).toString("utf8");
      } else if (existsSync("scenario/private.json") && !process.env.SCENARIO_SAMPLE) {
        source = "private.json";
        text = readFileSync("scenario/private.json", "utf8");
      } else {
        text = readFileSync("scenario/sample.json", "utf8");
      }
      console.log(`[scenario] source: ${source}`);
      return `export default ${JSON.stringify(JSON.parse(text))};`;
    },
  };
}

export default defineConfig({
  plugins: [scenarioPlugin(), react(), cloudflare()],
});
