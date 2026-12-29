{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.quantile-co.factory.playwright;
  # Match Playwright 1.66.1's browsers.json, not system Chromium: Chromium and
  # its headless shell are revision 1260, FFmpeg is revision 1013.
  playwrightVersion = "1.66.1";
  browserVersion = "161.0.8219.4";
  revision = "1260";
  # nixpkgs' Playwright is older, but its FFmpeg is the revision 1.66.1 names.
  ffmpegRevision = "1013";
  # Chrome for Testing names its folders after the platform. Playwright looks
  # for the same names, so each archive keeps its folder.
  releases = {
    x86_64-linux = {
      directory = "linux64";
      suffix = "linux64";
      shellHash = "sha256-kGQaXNm/B7d/oaRlcJixfL9LZDy+YG1G8PBjDF61THA=";
      chromeHash = "sha256-+WvEvuHW0N4mLBj6W4S/aOpHYQKZelA6hAMvm0H5nq8=";
      chromeExecutable = "chrome";
    };
    aarch64-linux = {
      directory = "linux-arm64";
      suffix = "linux-arm64";
      shellHash = "sha256-9TJMSLAYlfJEJWhNDpRo/N/ImHF9to0W0Vrmbk/l/w8=";
      chromeHash = "sha256-gGNuybqVqeovunpVpa+dxIsIW7cImHiEdqnohJCl184=";
      chromeExecutable = "chrome";
    };
    aarch64-darwin = {
      directory = "mac-arm64";
      suffix = "mac-arm64";
      shellHash = "sha256-RBm2Y0/3Q023tkelC9s4IX896LN35d4Qyuyhab+JBUk=";
      chromeHash = "sha256-qNcESJ1pNKZN6/VcS2zl/32yqTN7U1E8cVEm+PR1Kxw=";
      chromeExecutable = "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
    };
  };
  inherit (pkgs.stdenv.hostPlatform) isLinux system;
  release = releases.${system};
  archive =
    name:
    "https://cdn.playwright.dev/builds/cft/${browserVersion}/${release.directory}/${name}-${release.suffix}.zip";
  shellSource = pkgs.fetchzip {
    url = archive "chrome-headless-shell";
    hash = release.shellHash;
    stripRoot = false;
  };
  # nixpkgs unpacks the Linux Chrome into a folder it names itself, and takes
  # the macOS archive as it is.
  chromeSource = pkgs.fetchzip {
    url = archive "chrome";
    hash = release.chromeHash;
    stripRoot = isLinux;
  };
  fonts = pkgs.makeFontsConf { fontDirectories = [ pkgs.dejavu_fonts ]; };
  inherit (pkgs.playwright-driver) components;
  # On Linux nixpkgs patches the binaries to find their libraries in the Nix
  # store. A macOS archive runs as it is.
  shell =
    if isLinux then
      components.chromium-headless-shell.overrideAttrs { src = shellSource; }
    else
      shellSource;
  chrome =
    if isLinux then
      (components.chromium.override { fontconfig_file = fonts; }).overrideAttrs { src = chromeSource; }
    else
      chromeSource;
  shellFolder = "chrome-headless-shell-${release.suffix}";
  chromeFolder = "chrome-${release.suffix}";
  shellExecutable = "${shellFolder}/chrome-headless-shell";
  passthru = { inherit playwrightVersion browserVersion; };
  # Playwright starts the headless shell itself, so the fonts go in a wrapper
  # that takes the binary's place and its name.
  shellWithFonts =
    pkgs.runCommand "playwright-chromium-headless-shell-${browserVersion}"
      { nativeBuildInputs = [ pkgs.makeWrapper ]; }
      ''
        mkdir -p "$out/${shellFolder}"
        makeWrapper ${shell}/${shellExecutable} "$out/${shellExecutable}" \
          --set-default FONTCONFIG_FILE ${fonts}
      '';
in
{
  options.quantile-co.factory.playwright = {
    configFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/playwright/playwright.config.ts;
      description = "Playwright configuration seed for the scripted paths through the built product, in the Chrome for Testing that `browsers` pins.";
    };

    withVersion = lib.mkOption {
      type = lib.types.functionTo lib.types.package;
      default =
        version:
        assert lib.assertMsg (
          cfg.package.playwrightVersion == version
        ) "The npm Playwright version must match Factory's pinned browser.";
        cfg.package;
      description = "Select the configured browser after checking an exact client version.";
    };

    package = lib.mkOption {
      type = lib.types.package;
      default =
        pkgs.runCommand "playwright-chromium-${browserVersion}"
          {
            nativeBuildInputs = [ pkgs.makeWrapper ];
            inherit passthru;
            meta = {
              mainProgram = "chromium-headless-shell";
              platforms = builtins.attrNames releases;
            };
          }
          ''
            mkdir -p "$out/bin"
            makeWrapper ${shell}/${shellExecutable} "$out/bin/chromium-headless-shell" \
              --set FONTCONFIG_FILE ${fonts}
          '';
      description = "Pinned Playwright Chromium headless shell with Nix native libraries and fonts.";
    };

    browsers = lib.mkOption {
      type = lib.types.package;
      default =
        (pkgs.linkFarm "playwright-browsers-${playwrightVersion}" {
          "chromium-${revision}" = chrome;
          "chromium_headless_shell-${revision}" = shellWithFonts;
          "ffmpeg-${ffmpegRevision}" = components.ffmpeg;
        })
        // {
          inherit playwrightVersion browserVersion;
          chrome = "${chrome}/${chromeFolder}/${release.chromeExecutable}";
        };
      description = ''
        What `playwright install chromium ffmpeg` would download, as one folder
        for PLAYWRIGHT_BROWSERS_PATH: Chrome for Testing, its headless shell and
        the FFmpeg that records videos. Its `chrome` attribute is the path of
        the Chrome executable.
      '';
    };

    shellHook = lib.mkOption {
      type = lib.types.lines;
      default = ''
        export PLAYWRIGHT_BROWSERS_PATH="${cfg.browsers}"
        export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
        export CHROME="${cfg.browsers.chrome}"
      '';
      description = ''
        Opt-in browsers for the E2E tools. Playwright finds its browsers and
        FFmpeg without a download, and Bombadil finds Chrome through CHROME.
      '';
    };

    shellHookWithVersion = lib.mkOption {
      type = lib.types.functionTo lib.types.lines;
      default =
        version:
        assert lib.assertMsg (
          cfg.browsers.playwrightVersion == version
        ) "The npm Playwright version must match Factory's pinned browsers.";
        cfg.shellHook;
      description = "Select the shell hook after checking the exact @playwright/test version, which decides the browser builds Playwright looks for.";
    };
  };
}
