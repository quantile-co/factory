// GitHub Container Registry: it takes the job token with packages: write,
// and each image is tagged with the revision and, being from main, latest.
// The image's source label links its package to this repository.
import { AppError } from "@quantile-co/factory-utils/errors.ts";
import type { Registry } from "../services/registry.ts";
import { imageName, slug } from "../types/image.ts";
import type { Checked } from "../types/pushable.ts";
import { copyImages, type SkopeoOptions } from "./skopeo.ts";

const registry = "ghcr.io";

export interface GhcrOptions extends SkopeoOptions {
  readonly owner: string;
  /** The job's GitHub token. */
  readonly token: string;
}

export class GhcrRegistry implements Registry {
  readonly next = "Anyone can pull these once each package is public.";
  readonly #options: GhcrOptions;

  constructor(options: GhcrOptions) {
    if (!slug.test(options.owner))
      throw new AppError("invalid", "Invalid ghcr owner");
    this.#options = options;
  }

  async push(files: readonly Checked[], commit: string): Promise<string[]> {
    if (files.length === 0)
      throw new AppError("invalid", "Sign passed no images");
    const { owner, token } = this.#options;
    const pushed = copyImages(
      this.#options,
      registry,
      owner,
      token,
      files.flatMap(({ name, file }) =>
        [commit, "latest"].map((tag) => ({
          target: `${registry}/${owner}/${imageName(name)}:${tag}`,
          file,
        })),
      ),
    );
    return [...new Set(pushed)];
  }
}
