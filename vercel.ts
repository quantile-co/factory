// The factory web app (apps/web) builds only the production branch, which only admins update
// by signed fast-forward (#186).
export const config = {
  git: { deploymentEnabled: { "**": false, production: true } },
};
