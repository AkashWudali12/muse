import "../src/tfjsNodeUtilPolyfill.js";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";
import { extractPoseVectorsFromVideoFile } from "../src/processors/videoProcessor.js";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(scriptDir, "../..");
const sourceVideoPath = join(repoRoot, "ttls.mp4");
const groundTruthPath = join(repoRoot, "groundtruth.json");

async function main() {
  const result = await extractPoseVectorsFromVideoFile(sourceVideoPath);

  await writeFile(
    groundTruthPath,
    JSON.stringify(
      {
        sourceVideo: "ttls.mp4",
        vectors: result.vectors,
        currentPose: result.currentPose,
      },
      null,
      2
    )
  );

  console.log(`Wrote ${result.vectors.length} vectors to ${groundTruthPath}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
