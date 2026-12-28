{ lib, pkgs, ... }:
{
  options.quantile-co.factory.commitizen = {
    package = lib.mkOption {
      type = lib.types.package;
      # Upstream finds the last release by its Git tag and tags each bump. The
      # patch makes the release commit the release: cz bump reads the commits
      # whose subject is bump_message, and neither reads nor creates a tag.
      default = pkgs.commitizen.overridePythonAttrs (previous: {
        patches = (previous.patches or [ ]) ++ [ ./release-commits.patch ];
        # These upstream tests build their repositories from tags or expect a
        # bump to create one. default.test.ts tests the patched bump instead;
        # the rest of upstream's tests still run.
        disabledTestPaths = (previous.disabledTestPaths or [ ]) ++ [
          "tests/commands/test_bump_command.py"
          "tests/commands/test_changelog_command.py"
          "tests/commands/test_version_command.py"
          "tests/providers/test_scm_provider.py"
          "tests/test_git.py"
        ];
      });
      description = "Commitizen CLI that releases without Git tags: factory check's commitizen check checks unpushed commits with it, and cz bump makes the release commit.";
    };
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/commitizen/.cz.toml;
      description = "Native Commitizen configuration template.";
    };
  };
}
