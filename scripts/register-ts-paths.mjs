// Registers scripts/ts-paths-hooks.mjs (see there). Used via `node --import`.
import { register } from "node:module";

register("./ts-paths-hooks.mjs", import.meta.url);
