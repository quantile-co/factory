"""Regenerate wheels.json: python lock.py VERSION (requires uv, Python 3.12+, packaging)."""

import json
import subprocess
import sys
import tempfile
import tomllib
from pathlib import Path
from urllib.parse import unquote, urlsplit

from packaging.tags import compatible_tags, cpython_tags
from packaging.utils import parse_wheel_filename

Wheels = dict[str, dict[str, str]]


def resolve(system: str, version: str, directory: Path) -> Wheels:
    """The wheel of each package that `experiential` at `version` needs on `system`, with its hash."""
    arch = system.split("-", maxsplit=1)[0]
    target = f"{arch}-unknown-linux-gnu"
    platforms = [f"manylinux_2_{minor}_{arch}" for minor in range(40, 16, -1)]
    platforms += [f"manylinux2014_{arch}", f"linux_{arch}"]
    tags = [*cpython_tags((3, 12), ["cp312"], platforms), *compatible_tags((3, 12), "cp312", platforms)]
    ranks = {tag: i for i, tag in enumerate(tags)}
    lock = directory / "pylock.toml"
    compile_lock = [
        "uv",
        "--no-config",
        "pip",
        "compile",
        "--quiet",
        "--no-build",
        "--python",
        "3.12",
        "--python-platform",
        target,
        "--default-index",
        "https://pypi.org/simple",
        "--format",
        "pylock.toml",
        "-o",
        str(lock),
        "-",
    ]
    # uv comes from the dev shell's PATH, and every argument is written here or is the version a person typed.
    subprocess.run(compile_lock, input=f"experiential=={version}\n", text=True, check=True)  # noqa: S603
    packages: Wheels = {}
    for package in tomllib.loads(lock.read_text())["packages"]:
        candidates = []
        for wheel in package["wheels"]:
            url = wheel["url"]
            if urlsplit(url).hostname != "files.pythonhosted.org":
                sys.exit(f"{url} is not on files.pythonhosted.org")
            filename = unquote(urlsplit(url).path.split("/")[-1])
            matches = parse_wheel_filename(filename)[3] & ranks.keys()
            if matches:
                candidates.append((min(ranks[tag] for tag in matches), url, wheel["hashes"]["sha256"]))
        _, url, sha256 = min(candidates)
        packages[package["name"]] = {"url": url, "sha256": sha256}
    return packages


if __name__ == "__main__":
    version = sys.argv[1]
    with tempfile.TemporaryDirectory() as tmp:
        resolved = {s: resolve(s, version, Path(tmp)) for s in ["x86_64-linux"]}
    common = {k: v for k, v in next(iter(resolved.values())).items() if all(p.get(k) == v for p in resolved.values())}
    systems = {s: {k: v for k, v in p.items() if k not in common} for s, p in resolved.items()}
    content = {"version": version, "common": common, "systems": systems}
    Path(__file__).with_name("wheels.json").write_text(json.dumps(content, indent=2, sort_keys=True) + "\n")
