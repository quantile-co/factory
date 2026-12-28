// pnpm runs this just before it packs a package for publishing.
//
// A package.json has one list of exports, and it points at src so that
// nothing has to be built while developing. A published package holds only
// dist, so here the same list is pointed at dist:
//   { "build": "./dist/x/*.d.ts", "default": "./src/x/*.ts" }
// becomes
//   { "types": "./dist/x/*.d.ts", "default": "./dist/x/*.js" }
function beforePacking(pkg) {
  if (!pkg.name?.startsWith("@quantile-co/factory-") || !pkg.exports)
    return pkg;
  pkg.exports = Object.fromEntries(
    Object.entries(pkg.exports).map(([path, target]) => [
      path,
      typeof target === "object" && "build" in target
        ? {
            types: target.build,
            default: target.default
              .replace("./src/", "./dist/")
              .replace(/\.tsx?$/, ".js"),
          }
        : target,
    ]),
  );
  return pkg;
}

export const hooks = { beforePacking };
