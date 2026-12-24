import { dts } from "rolldown-plugin-dts";
import { defineConfig } from "vite";

// The published package bundles everything it runs, Commander included, so
// it has no runtime dependencies: the lockfile's integrity hash covers every
// byte a pinned command runs. Each source module stays its own file, so the
// CLI's module is the one Node runs and the only one where import.meta.main
// holds.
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
        amp: "src/amp/plugin.ts",
        "cli/index": "src/cli/index.ts",
        repo: "src/features/check/server/run.ts",
      },
      formats: ["es"],
      fileName: (_format, name) => `${name}.js`,
    },
    rolldownOptions: {
      platform: "node",
      output: {
        preserveModules: true,
        preserveModulesRoot: ".",
      },
      // Amp supplies its plugin types; the published declarations import them.
      external: [/^node:/, "@ampcode/plugin"],
    },
  },
}));
