const APPS = {
  regex: "^(web|backend|worker|publisher|infra)(/|$)",
  message: "Apps never import each other, and packages never import apps. Share code through packages/.",
};

export const borders = (...extra) => ({
  rules: { "no-restricted-imports": ["error", { patterns: [APPS, ...extra] }] },
});
