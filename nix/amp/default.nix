{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.quantile-co.factory.amp;
  nixcache = config.quantile-co.factory.nixcache;
in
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
    pluginFile = lib.mkOption {
      type = lib.types.path;
      default = ../../etc/amp/plugin.ts;
      description = "Amp factory plugin entry that re-exports @quantile-co/factory-amp; copy to .amp/plugins/factory.ts and depend on @quantile-co/factory-amp.";
    };
    nixcache = {
      audience = lib.mkOption {
        type = lib.types.str;
        default = "namespace-nixcache";
        description = "Audience of the Amp workload-identity token that the Namespace trust relationship accepts.";
      };
      package = lib.mkOption {
        type = lib.types.package;
        default = pkgs.writeShellApplication {
          name = "factory-amp-nixcache";
          runtimeInputs = [
            pkgs.namespace-cli
            pkgs.coreutils
            pkgs.gnused
            nixcache.package
          ];
          text = ''
            tenant=${lib.escapeShellArg nixcache.tenant}
            key=${lib.escapeShellArg nixcache.publicKey}
            port=${toString nixcache.port}
            config=''${XDG_CONFIG_HOME:-$HOME/.config}
            umask 077
            # Without the signing key Nix rejects every cached path.
            [[ ''${AMP_ORB:-} == 1 && -n $tenant && -n $key ]] || exit 0
            case ''${1:-} in
            start)
                # Restart on every wake to replace a token that expired while the
                # orb was paused; start alone keeps an unchanged running service.
                amp orb service start factory-amp-nixcache --port "$port" \
                    --command "exec $(realpath "$0") run" >/dev/null
                amp orb service restart factory-amp-nixcache >/dev/null
                conf=$config/nix/nix.conf
                mkdir -p "$config/nix"
                touch "$conf"
                sed -i '/^# >>> factory nixcache$/,/^# <<< factory nixcache$/d' "$conf"
                printf '%s\n' '# >>> factory nixcache' "extra-substituters = http://127.0.0.1:$port" \
                    "extra-trusted-public-keys = $key" '# <<< factory nixcache' >>"$conf"
                ;;
            run)
                # The tenant's trust relationship grants only blob read and exists
                # on nix-cache, so the proxy never publishes or falls back upstream.
                # nixcache reads its token once, and exchanged tokens last at most
                # 24h, so restart it with a fresh token before then.
                while true; do
                    if ! jwt=$(amp orb id-token --audience ${lib.escapeShellArg cfg.nixcache.audience} --subject-scope workspace --ttl-seconds 600) ||
                        ! nsc auth exchange-oidc-token --tenant_id "$tenant" --token "$jwt" \
                            --duration 24h --keychain factory-nixcache >/dev/null; then
                        echo 'Namespace Nix cache: token exchange failed; retrying in 60s.' >&2
                        sleep 60
                        exit 1
                    fi
                    unset jwt
                    # The same identity may read the Namespace Turbo cache. Turbo
                    # reads the cache URL, team and token from its global config,
                    # so every shell sees the refreshed token, and turbo.json names
                    # no cache, so Vercel builds use Vercel's. The turbo module
                    # requests remote reads.
                    if turbo=$(NSC_TOKEN_FILE=$config/ns/keychain/factory-nixcache.json \
                        nsc cache turborepo setup --team main --read-only --token_duration 23h) &&
                        api=$(sed -n 's/^TURBO_API=//p' <<<"$turbo") && [[ -n $api ]] &&
                        team=$(sed -n 's/^TURBO_TEAM=//p' <<<"$turbo") && [[ -n $team ]] &&
                        token=$(sed -n 's/^TURBO_TOKEN=//p' <<<"$turbo") && [[ -n $token ]]; then
                        mkdir -p "$config/turborepo"
                        printf '{"apiUrl":"%s","teamSlug":"%s","token":"%s"}\n' "$api" "$team" "$token" \
                            >"$config/turborepo/config.json"
                    else
                        echo 'Namespace Turbo cache: token setup failed; Turbo stays local.' >&2
                    fi
                    unset turbo api team token
                    status=0
                    NSC_TOKEN_FILE=$config/ns/keychain/factory-nixcache.json timeout 23h \
                        nixcache -foreground -listen "127.0.0.1:$port" \
                        -cache_dir "''${XDG_CACHE_HOME:-$HOME/.cache}/nixcache/orb" -cache-upstream=off ||
                        status=$?
                    [[ $status == 124 ]] || exit "$status"
                done
                ;;
            *)
                echo 'Usage: factory-amp-nixcache start|run' >&2
                exit 2
                ;;
            esac
          '';
        };
        description = "Amp orb Namespace cache reader: exchanges Amp workload identity for a read-only token, supervises the Nix proxy and keeps the Namespace Turbo cache URL, team and a read-only token in Turbo's global config. Put it in the dev shell; resume runs it.";
      };
    };
  };
}
