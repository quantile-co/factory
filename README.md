<!-- markdownlint-disable MD041 -->
<br>

<div align="center">
  <h1>Quantile factory</h1>
  <p><em>Quantile software factory</em></p>
  <p>
    <a href="#prerequisites">Prerequisites</a> ·
    <a href="#development">Development</a> ·
    <a href="#skills">Skills</a>
  </p>
</div>

<br>
<!-- markdownlint-enable MD041 -->

## Prerequisites

- [Nix](https://nix.dev/install-nix.html)
- [direnv](https://direnv.net/docs/installation.html)

After cloning, allow direnv to load the development environment:

```sh
direnv allow
```

## Development

### Install

```sh
pnpm install --frozen-lockfile
```

### Checks

```sh
pnpm run check
pnpm run fix
```

### Tests

```sh
pnpm test
```

## Skills

Start `amp` in this repository and ask for the skill by name.

- **Day Zero deployment**: `Use the day-zero-deploy skill.`
- **Steady-state deployment**: `Use the deploy skill.`
