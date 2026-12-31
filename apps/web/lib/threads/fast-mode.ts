const reasons: Record<string, string> = {
  extra_usage_disabled: "the account has no usage credits turned on, and fast mode is paid only with them",
  free: "the account has no paid plan or usage credits",
  preference: "the organization of the account turned it off",
  model_not_allowed: "the account cannot use it with this model",
  network_error: "Claude Code could not ask whether the account has it",
  pending: "Claude Code did not know yet whether the account has it",
  not_first_party: "the login of the account does not offer it",
  disabled_by_env: "it is turned off on the machine",
  sdk_opt_in_required: "Claude Code did not get the request for it",
  cooldown: "it was used too much, and rests for a while",
  unknown: "Claude Code gave no reason",
};

// Why a call that asked for fast mode did not get it. The answer can also not say its speed, and then nobody knows.
export const refusedInWords = (why: string) =>
  why === "not_said"
    ? "Fast mode was asked for, and Claude did not say whether it gave it"
    : `Fast mode was asked for, and Claude did not give it: ${reasons[why] ?? why}`;
