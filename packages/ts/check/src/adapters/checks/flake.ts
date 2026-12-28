// Flake: `nix flake check` passes.
import type { RepositoryCheck } from "../../services/run.ts";

export const flake: RepositoryCheck = {
  name: "flake",
  run: ({ tool }) => {
    tool.run("nix", ["flake", "check", "."]);
  },
};
