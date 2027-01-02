import node from "@anvil/config/eslint/node";
import { defineConfig } from "eslint/config";

// The types know which globals there are, also those of the code that runs in a page.
export default defineConfig([...node, { rules: { "no-undef": "off" } }]);
