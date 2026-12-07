#!/usr/bin/env bash
# Prints the CHANGELOG.md section for version $1 ("## [1.2.0] - date" or "## 1.2.0").
# Exits 1, naming the version, when the section is missing or empty.
set -euo pipefail
version="${1:?usage: release-notes.sh <version>}"
notes="$(awk -v v="$version" '
  /^## / { if (found) exit; h = $2; gsub(/[\[\]]/, "", h); if (h == v) { found = 1; next } }
  found { print }
' CHANGELOG.md | sed -e '/./,$!d')"
if [ -z "${notes//[[:space:]]/}" ]; then
  echo "release-notes: CHANGELOG.md has no section for $version; add \"## [$version] - <date>\" with its changes." >&2
  exit 1
fi
printf '%s\n' "$notes"
