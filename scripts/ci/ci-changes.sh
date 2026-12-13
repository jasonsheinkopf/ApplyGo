#!/usr/bin/env bash
# Decide which ApplyGo CI work a change needs, to keep GitHub Actions minutes
# down. Writes to $GITHUB_OUTPUT (or stdout when run locally):
#   code=true|false        false only when every changed file is Markdown or under docs/
#                          (informational; the pipeline and browser workflows use path filters)
#   diagrams=all|changed|none
#   diagram_files=<space-separated changed Markdown paths> (when diagrams=changed)
# Any doubt (unknown base, failed diff, CI tooling changed) runs everything.
# Usage: scripts/ci/ci-changes.sh <base-sha> [head-sha]
set -uo pipefail

base="${1:-}"
head="${2:-HEAD}"
out="${GITHUB_OUTPUT:-/dev/stdout}"

emit_all() {
  echo "Running every check: $1"
  { echo "code=true"; echo "diagrams=all"; echo "diagram_files="; } >> "$out"
  exit 0
}

if [[ -z "$base" || "$base" =~ ^0+$ ]]; then
  emit_all "no base commit to compare against"
fi
git cat-file -e "${base}^{commit}" 2>/dev/null || git fetch --quiet --depth=1 origin "$base" 2>/dev/null || true
if ! changed="$(git diff --name-only "$base" "$head" 2>/dev/null)"; then
  emit_all "could not diff $base..$head"
fi
if [[ -z "$changed" ]]; then
  emit_all "empty diff"
fi

code=false
diagrams=none
diagram_files=()
while IFS= read -r file; do
  case "$file" in
    .github/workflows/ci.yml|.github/puppeteer-config.json|scripts/checks/extract_mermaid.py|scripts/ci/ci-changes.sh)
      emit_all "CI tooling changed ($file)" ;;
  esac
  case "$file" in
    *.md)
      diagram_files+=("$file") ;;
    docs/*) ;;
    *) code=true ;;
  esac
done <<< "$changed"

if (( ${#diagram_files[@]} > 0 )); then
  diagrams=changed
fi

echo "Changed files:"; printf '  %s\n' $changed
echo "code=$code diagrams=$diagrams"
{
  echo "code=$code"
  echo "diagrams=$diagrams"
  echo "diagram_files=${diagram_files[*]:-}"
} >> "$out"
