{ lib, ... }:
{
  options.quantile-co.factory.brand = {
    directory = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/brand;
      description = "Generated Quantile logo, wordmark, icon and social image files; copy the ones a repository uses, such as \${directory}/wordmark-light.svg.";
    };
  };
}
