ARG NAMESPACE_BASE_IMAGE_REF
FROM node:24-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54 AS node24
FROM nixos/nix:2.28.3@sha256:e623d73af9cac82d1b50784c83e0cf2a4b83bfd2cfe8d5b67809a2fc94e043ac AS factory
RUN nix --extra-experimental-features 'nix-command flakes' build 'github:quantile-co/factory/25d0a89d5b5d6068a4d9063375205b2b2e63731b#factory-github' --out-link /result && cp -a /result/. /runtime
FROM ${NAMESPACE_BASE_IMAGE_REF}
COPY --from=node24 /usr/local/bin/node /usr/local/bin/node
COPY --from=factory /runtime/ /opt/factory-github/
ENV ACTIONS_RUNNER_HOOK_JOB_COMPLETED=/opt/factory-github/bin/job-completed.sh
USER root
RUN node --version && node -e 'if (Number(process.versions.node.split(".")[0]) !== 24) process.exit(1)' && /opt/factory-github/packages/github/src/runner/runner-collector --version
USER runner
