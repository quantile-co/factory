{ lib, ... }:
{
  options.quantile-co.factory.agents.configFile = lib.mkOption {
    type = lib.types.path;
    default = ../../etc/agents/AGENTS.md;
    description = "Root AGENTS.md seed: the commands, the tiers and rings, the rules an agent must ask before changing, the names, and the books the rules come from. The repository adds what it is and its own rules at the top.";
  };
}
