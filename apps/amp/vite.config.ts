import { dts } from "rolldown-plugin-dts";
import { defineConfig } from "vite";

// Bun bundles the plugin's code into dist/factory.js; this bundles only its
// declarations into dist/factory.d.ts, so a repository's
// .amp/plugins/factory.ts type-checks.
export default defineConfig({
  oxc: { exclude: [/\.js$/, /\.d\.[cm]?ts$/] },
  plugins: [
    dts({
      generator: "tsgo",
      emitDtsOnly: true,
    }),
  ],
  build: {
    emptyOutDir: false,
    lib: {
      entry: { factory: "src/index.ts" },
      formats: ["es"],
      // The plugin names the declarations after this, adding .d itself.
      fileName: (_format, name) => `${name}.ts`,
    },
    rolldownOptions: { external: [/^node:/, "@ampcode/plugin"] },
  },
});
