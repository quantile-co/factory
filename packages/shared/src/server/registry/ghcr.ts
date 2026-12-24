// GitHub Container Registry: it takes the job token with packages: write,
// and each image is tagged with the revision and, being from main, latest.
// The image's source label links its package to this repository.
import { copyImages, type SkopeoOptions } from "./skopeo.ts";
import { imageName, type Registry, slug } from "./types.ts";

const registry = "ghcr.io";

export interface GhcrOptions extends SkopeoOptions {
  readonly owner: string;
  /** The job's GitHub token. */
  readonly token: string;
}

export function ghcr(options: GhcrOptions): Registry {
  if (!slug.test(options.owner)) throw new Error("Invalid ghcr owner");
  return {
    next: "Anyone can pull these once each package is public.",
    push: async (files, commit) => {
      if (files.length === 0) throw new Error("Sign handed over no images");
      const pushed = copyImages(
        options,
        registry,
        options.owner,
        options.token,
        files.flatMap(({ name, file }) =>
          [commit, "latest"].map((tag) => ({
            target: `${registry}/${options.owner}/${imageName(name)}:${tag}`,
            file,
          })),
        ),
      );
      return [...new Set(pushed)];
    },
  };
}
