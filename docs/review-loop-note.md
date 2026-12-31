# Review loop note

A review gate with `on_fail: { goto: "build" }` sends the work back to the earlier step with feedback until it approves.
