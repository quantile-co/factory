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
    ./dependency-cruiser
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
    ./python
    ./readme
    ./renovate
    ./resend-cli
    ./ruff
    ./semgrep
    ./shellcheck
    ./statix
    ./taplo
    ./trivy
    ./turbo
    ./typescript
    ./typos
    ./uv
    ./vale
    ./vitest
    ./web
    ./yamllint
  ];
  _module.args = {
    llmAgents = factoryInputs.llm-agents;
    rulesSource = factoryInputs.semgrep-rules;
  };
}
