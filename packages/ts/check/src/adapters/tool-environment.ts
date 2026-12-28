// What two families of tools need in their environment, whichever check
// runs them.

/** Go tools must use the pinned toolchain and never touch go.mod or go.sum. */
export const goEnvironment: NodeJS.ProcessEnv = {
  GOROOT: undefined,
  GOBIN: undefined,
  GOTOOLCHAIN: "local",
  GOFLAGS: "-mod=readonly -buildvcs=false",
};

/** Semgrep reports nothing home and never checks for a new version. */
export const semgrepEnvironment: NodeJS.ProcessEnv = {
  SEMGREP_SEND_METRICS: "off",
  SEMGREP_ENABLE_VERSION_CHECK: "0",
};
