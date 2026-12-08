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
        description = "Amp orb Namespace Nix cache reader: exchanges Amp workload identity for a read-only token and supervises the proxy. Put it in the dev shell; resume runs it.";
      };
    };
  };
}
