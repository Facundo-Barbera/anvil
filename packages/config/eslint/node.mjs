import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";
import { borders } from "./borders.mjs";

export default defineConfig([
  js.configs.recommended,
  ...tseslint.configs.recommended,
  borders(),
  {
    files: ["**/*.js"],
    languageOptions: { globals: { AbortSignal: "readonly", fetch: "readonly", process: "readonly" } },
  },
  globalIgnores(["dist/**", "cdk.out/**", "release/**"]),
]);
