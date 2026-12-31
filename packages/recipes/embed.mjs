// Keeps the helpers as the text that runs next to a script.
import { readFileSync, writeFileSync } from "node:fs";

const text = readFileSync("dist/helpers.js", "utf8");
if (/^import /m.test(text)) throw new Error("helpers.ts can import only types: its text runs where there is nothing else");
writeFileSync("dist/helpers-text.js", `export const TEXT = ${JSON.stringify(text)};\n`);
