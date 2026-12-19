{ lib, pkgs, ... }:
{
  options.quantile-co.factory.renovate = {
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/renovate/renovate.json;
      description = "Opt-in Renovate repository configuration; copy to .github/renovate.json to enable the Renovate workflow.";
    };
    package = lib.mkOption {
      type = lib.types.package;
      # Repositories with pull requests disabled answer 404 when Renovate lists
      # pull requests; upstream treats that as a GitHub outage and aborts. The
      # Dependency Dashboard patch replaces upstream's pull request sections with
      # ones for updates that land through Check and the factory app.
      default = pkgs.renovate.overrideAttrs (previous: {
        patches = (previous.patches or [ ]) ++ [
          ./pull-requests-disabled.patch
          ./dashboard.patch
        ];
      });
      description = "Renovate CLI that runs on repositories with pull requests disabled.";
    };
  };
}
