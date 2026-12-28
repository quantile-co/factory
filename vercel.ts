// The factory Vercel project builds the web app (apps/ts/web) from the repository root, so Vercel
// reads this file, and only from the production branch, which only admins update by signed
// fast-forward (#186).
export const config = {
  git: { deploymentEnabled: { "**": false, production: true } },
  services: { web: { root: "apps/ts/web/", framework: "nextjs" } },
  rewrites: [{ source: "/(.*)", destination: { service: "web" } }],
};
