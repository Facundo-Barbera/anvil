const APPS = {
  regex: "^(web|worker|publisher|infra)(/|$)",
  message: "Apps never import each other, and packages never import apps. Share code through packages/.",
};

const PATHS = {
  regex: "\\.\\./(apps|packages|infra|web|worker|publisher)/",
  message: "Import another package by its name, not by its path.",
};

export const borders = (...extra) => ({
  rules: { "no-restricted-imports": ["error", { patterns: [APPS, PATHS, ...extra] }] },
});
