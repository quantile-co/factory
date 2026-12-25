{ factoryInputs, ... }:
{
  imports = [
    ./actionlint
    ./amp
    ./brand
    ./clang-format
    ./clang-tidy
    ./clickhousectl
    ./commitizen
    ./direnv
    ./editorconfig
    ./emscripten
    ./experiential
    ./files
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
    ./prek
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
