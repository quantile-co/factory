import { dts } from "rolldown-plugin-dts";
import { defineConfig } from "vite";

// The published package bundles the workspace libraries and commander, so it
// has no runtime dependencies: the lockfile's integrity hash covers every byte
// a pinned command runs.
export default defineConfig(({ command }) => ({
  oxc: { exclude: [/\.js$/, /\.d\.[cm]?ts$/] },
  plugins:
    command === "build"
      ? [dts({ generator: "tsgo", tsconfig: "tsconfig.build.json" })]
      : [],
  build: {
    target: "node26",
    minify: false,
    lib: {
      entry: {
        amp: "src/amp.ts",
        github: "src/github.ts",
        namespace: "src/namespace.ts",
        repo: "src/repo.ts",
        "bin/factory-github": "src/bin/factory-github.ts",
        "bin/factory-repo": "src/bin/factory-repo.ts",
      },
      formats: ["es"],
      fileName: (_format, name) => `${name}.js`,
    },
    rolldownOptions: {
      platform: "node",
      // Amp supplies its plugin types; the published declarations import them.
      external: [/^node:/, "@ampcode/plugin"],
    },
  },
}));
