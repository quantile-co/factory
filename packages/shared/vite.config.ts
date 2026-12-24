import { dts } from "rolldown-plugin-dts";
import { defineConfig } from "vite";

// The published library bundles nothing from npm: each source module stays
// its own file, with its declarations, and the brand assets ship as files.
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
        check: "src/features/check/server/checkRunner.ts",
        squared: "src/features/check/squared.ts",
        renovate: "src/features/renovate/types.ts",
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
      external: [/^node:/],
    },
  },
}));
