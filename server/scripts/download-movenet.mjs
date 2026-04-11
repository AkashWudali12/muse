/**
 * Downloads MoveNet SinglePose Lightning via tfhub.dev (each asset gets its own redirect).
 *   node scripts/download-movenet.mjs
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(__dirname, "../models/movenet-lightning");

const TFHUB_ASSET_BASE =
  "https://tfhub.dev/google/tfjs-model/movenet/singlepose/lightning/4";
const TFHUB_SUFFIX = "?tfjs-format=file";

async function fetchBinary(url) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) {
    throw new Error(`GET ${url} -> ${res.status}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

async function main() {
  const modelUrl = `${TFHUB_ASSET_BASE}/model.json${TFHUB_SUFFIX}`;
  const modelBuf = await fetchBinary(modelUrl);
  const text = modelBuf.toString("utf8");
  const modelJson = JSON.parse(text);

  await mkdir(OUT_DIR, { recursive: true });
  await writeFile(join(OUT_DIR, "model.json"), text, "utf8");

  for (const group of modelJson.weightsManifest ?? []) {
    for (const rel of group.paths ?? []) {
      const buf = await fetchBinary(`${TFHUB_ASSET_BASE}/${rel}${TFHUB_SUFFIX}`);
      if (buf.length < 1000) {
        throw new Error(`Suspiciously small ${rel} (${buf.length} bytes)`);
      }
      await writeFile(join(OUT_DIR, rel), buf);
      console.log(`Wrote ${rel} (${buf.length} bytes)`);
    }
  }

  console.log(`Done: ${OUT_DIR}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
