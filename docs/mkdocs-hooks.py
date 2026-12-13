"""Build hooks for the ApplyGo documentation site (mkdocs.yml loads this file).

The site is built from the repository as it is, with no copies and no symlinks:

- Pages keep their repository paths. `docs/install.md` stays `docs/...`, the
  playbooks stay `playbooks/...`, and the root README.md is the home page. So a
  relative link that works on GitHub works on the site too.
- `SITE_FILES` below lists what is published. Everything else (code, tests,
  data) stays out of the site.
- A link to a repository file that is not published (a script, a workflow, a
  SQL file) is rewritten to that file on GitHub. The GitHub address comes from
  the build environment (GITHUB_REPOSITORY in Actions, else the `origin`
  remote), never from a file in the repository.
"""

from __future__ import annotations

import logging
import os
import posixpath
import re
import subprocess
from fnmatch import fnmatch

from mkdocs.structure.files import File, Files

log = logging.getLogger("mkdocs.hooks.applygo")

# Published paths, relative to the repository root (fnmatch patterns; `*` also
# matches `/`).
SITE_FILES = [
    "README.md",
    "AGENTS.md",
    "START_HERE.md",
    "CONTRIBUTING.md",
    "SECURITY.md",
    "CODE_OF_CONDUCT.md",
    "CHANGELOG.md",
    "api/README.md",
    "apply/README.md",
    "examples/README.md",
    "neon/README.md",
    "neon/functions/src/career-ats-hydrator/README.md",
    "scripts/README.md",
    "web/README.md",
    "docs/*",
    "playbooks/*",
]
# Never published, even when a pattern above matches.
NOT_PUBLISHED = ["docs/mkdocs-hooks.py", "*/__pycache__/*", "*.pyc", "*/.DS_Store"]

BRANCH = "main"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
_state: dict = {"repo": None, "published": set()}


def _repo_url() -> str | None:
    """https://github.com/<owner>/<name> of the repository being built, if known."""
    server = os.environ.get("GITHUB_SERVER_URL", "https://github.com").rstrip("/")
    if os.environ.get("GITHUB_REPOSITORY"):
        return f"{server}/{os.environ['GITHUB_REPOSITORY']}"
    try:
        remote = subprocess.run(
            ["git", "remote", "get-url", "origin"], cwd=ROOT, capture_output=True, text=True, check=True
        ).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return None
    match = re.match(r"^(?:https://(?:[^@/]+@)?github\.com/|git@github\.com:)([\w.-]+/[\w.-]+?)(?:\.git)?/?$", remote)
    return f"https://github.com/{match.group(1)}" if match else None


def _published(path: str) -> bool:
    return any(fnmatch(path, p) for p in SITE_FILES) and not any(fnmatch(path, p) for p in NOT_PUBLISHED)


def on_config(config, **kwargs):
    _state["repo"] = _repo_url()
    if _state["repo"] and not config.get("repo_url"):
        config["repo_url"] = _state["repo"]
        config["edit_uri"] = f"edit/{BRANCH}/"
    if config.get("repo_url") and not config.get("repo_name"):
        # MkDocs derives repo_name from repo_url while it loads mkdocs.yml, before this hook
        # sets repo_url, so the header would show "None". Use "<owner>/<name>" from the URL.
        config["repo_name"] = "/".join(config["repo_url"].rstrip("/").split("/")[-2:])
    return config


def on_files(files: Files, config, **kwargs) -> Files:
    """Replace the docs_dir listing with the published repository files, at their repository paths."""
    docs_dir = os.path.abspath(config["docs_dir"])
    keep = [f for f in files if not f.src_dir or os.path.abspath(f.src_dir) != docs_dir]  # theme assets
    paths = []
    for top, dirs, names in os.walk(ROOT):
        rel_top = os.path.relpath(top, ROOT).replace(os.sep, "/")
        dirs[:] = sorted(d for d in dirs if not d.startswith(".") and d not in ("node_modules", "site", "dist"))
        for name in sorted(names):
            path = name if rel_top == "." else f"{rel_top}/{name}"
            if _published(path):
                paths.append(path)
    site = [File(p, ROOT, config["site_dir"], config["use_directory_urls"]) for p in paths]
    _state["published"] = {f.src_uri for f in site}
    return Files(keep + site)


_FENCE = re.compile(r"^(```|~~~)")
_LINK = re.compile(r"(\]\(|<img [^>]*src=\")([^)\"\s]+)")


def _rewrite(target: str, page_dir: str) -> str:
    if re.match(r"^[a-z][a-z0-9+.-]*:|^//|^#", target, re.I):
        return target
    path, _, anchor = target.partition("#")
    resolved = posixpath.normpath(posixpath.join(page_dir, path))
    if resolved.startswith(".."):
        return target
    if resolved in _state["published"]:
        return target
    full = os.path.join(ROOT, resolved)
    readme = f"{resolved}/README.md" if resolved != "." else "README.md"
    if os.path.isdir(full) and readme in _state["published"]:
        # A folder link opens the folder's README page on the site.
        rel = posixpath.relpath(readme, page_dir or ".")
        return rel + (f"#{anchor}" if anchor else "")
    if not os.path.exists(full):
        return target  # left for MkDocs to report as a broken link
    if not _state["repo"]:
        log.info("No GitHub address known; leaving the link to %s as it is", resolved)
        return target
    kind = "tree" if os.path.isdir(full) else "blob"
    return f"{_state['repo']}/{kind}/{BRANCH}/{resolved}" + (f"#{anchor}" if anchor else "")


def on_page_markdown(markdown: str, page, config, files, **kwargs) -> str:
    page_dir = posixpath.dirname(page.file.src_uri)
    out, fenced = [], False
    for line in markdown.split("\n"):
        if _FENCE.match(line.lstrip()):
            fenced = not fenced
        if not fenced:
            line = _LINK.sub(lambda m: m.group(1) + _rewrite(m.group(2), page_dir), line)
        out.append(line)
    return "\n".join(out)
