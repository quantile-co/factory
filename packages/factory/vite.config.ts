import { dts } from "rolldown-plugin-dts";
import { defineConfig } from "vite";

// The published package bundles the workspace libraries, so it has no
// runtime dependencies: the lockfile's integrity hash covers every byte a
// pinned command runs. Each source module stays its own file, so a command's
// module is the one Node runs and the only one where import.meta.main holds.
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
        repo: "src/repo.ts",
      },
      formats: ["es"],
      fileName: (_format, name) => `${name}.js`,
    },
    rolldownOptions: {
      platform: "node",
      output: {
        preserveModules: true,
        preserveModulesRoot: "..",
        // npm runs factory-github from this module, so it needs a shebang;
        // repo.ts, an entry, keeps its own.
        banner: (chunk) =>
          chunk.fileName === "github/src/index.js" ? "#!/usr/bin/env node" : "",
      },
      // Amp supplies its plugin types; the published declarations import them.
      external: [/^node:/, "@ampcode/plugin"],
    },
  },
}));
