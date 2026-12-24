{ lib, ... }:
{
  # Brand assets ship on npm in @quantile-co/factory-shared; this option keeps
  # downstream flakes working until they copy the files from that package.
  options.quantile-co.factory.brand = {
    directory = lib.mkOption {
      type = lib.types.path;
      default = ../../packages/shared/brand;
      description = "Generated Quantile logo, wordmark, icon and social image files; copy the ones a repository uses, such as \${directory}/wordmark-light.svg.";
    };
  };
}
