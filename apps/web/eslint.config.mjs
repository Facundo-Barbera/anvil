import { borders } from "@anvil/config/eslint/borders";
import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  borders({
    regex: "^(@radix-ui/|radix-ui(/|$)|@base-ui/|shadcn(/|$)|@ui-sdk/|@/components/ui(/|$))",
    message: "Screens use the components in packages/ui.",
  }),
  globalIgnores([".next/**", "next-env.d.ts"]),
]);
