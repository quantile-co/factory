{ factoryInputs, ... }:
{
  imports = [
    ./actionlint
    ./amp
    ./clang-format
    ./clang-tidy
    ./cli
    ./clickhousectl
    ./commitizen
    ./direnv
    ./editorconfig
    ./emscripten
    ./experiential
    ./flake
    ./git
    ./github
    ./gitleaks
    ./golangci-lint
    ./husky
    ./knip
    ./langfuse
    ./license
    ./markdownlint-cli2
    ./mypy
    ./nixcache
    ./oxfmt
    ./oxlint
    ./playwright
    ./pnpm
    ./prettier
    ./protoc
    ./pylint
    ./readme
    ./renovate
    ./resend-cli
    ./ruff
    ./semgrep
    ./shellcheck
    ./taplo
    ./trivy
    ./turbo
    ./typescript
    ./typos
    ./uv
    ./vale
    ./web
    ./yamllint
  ];
  _module.args = {
    llmAgents = factoryInputs.llm-agents;
    rulesSource = factoryInputs.semgrep-rules;
  };
}
