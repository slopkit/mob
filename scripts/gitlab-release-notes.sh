#!/bin/sh
# Writes release-notes.md for the GitLab Release: the CHANGELOG.md section of
# the tag plus the install instructions.
#
#   scripts/gitlab-release-notes.sh <tag>      (reads CI_COMMIT_TAG if no argument)
#
# POSIX sh: the release job runs it in the glab image, which has no bash.
set -eu

tag="${1:-${CI_COMMIT_TAG:?usage: gitlab-release-notes.sh <tag>}}"
here="$(cd "$(dirname "$0")" && pwd)"

sh "$here/release-notes.sh" "$tag" > release-notes.md
cat >> release-notes.md <<'NOTES'

### Install

`curl -fsSL https://community.slopkit.dev/install.sh | sh` installs `community` (Linux x86_64, no Nix needed) from the stable channel and checks its SHA-256. It needs Postgres and its settings in the environment: see the README, Configuration. Installed binaries update themselves with `community update`.
NOTES
