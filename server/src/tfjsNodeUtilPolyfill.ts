/**
 * Node.js 23+ removed legacy helpers like util.isNullOrUndefined.
 * @tensorflow/tfjs-node still calls them via require("util") — patch the
 * shared CJS module before any tfjs-node code loads.
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const util = require("util") as typeof import("node:util") & {
  isNullOrUndefined?: (v: unknown) => boolean;
};

if (typeof util.isNullOrUndefined !== "function") {
  util.isNullOrUndefined = (v: unknown) => v === null || v === undefined;
}
