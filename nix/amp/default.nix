{ lib, ... }:
{
  options.quantile-co.factory.amp = {
    setupFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/amp/setup;
      description = "Amp orb setup hook; copy to .agents/setup.";
    };
    resumeFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/amp/resume;
      description = "Amp orb resume hook; copy to .agents/resume.";
    };
  };
}
