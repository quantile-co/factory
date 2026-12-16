// The trust-boundary project builds only factory's production branch, which
// only admins update by signed fast-forward (#186).
export const config = {
  git: { deploymentEnabled: { "**": false, production: true } },
  // The functions use only Node built-ins, so nothing is installed or built.
  installCommand: "",
  buildCommand: "",
  regions: ["iad1"],
};
