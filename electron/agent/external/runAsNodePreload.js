// Loaded before an adapter. The variable made this Electron binary behave as Node; programs the
// tools start (builds, other Electron apps) must not inherit it.
delete process.env.ELECTRON_RUN_AS_NODE
