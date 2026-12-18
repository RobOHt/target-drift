#!/usr/bin/env bash
# Publish the app to the gh-pages branch of github.com/RobOHt/target-drift as one commit:
#   1. refuse unless scripts/ci.sh passes (--skip-ci skips the checks, with a loud warning)
#   2. npm run build and add dist/.nojekyll, so GitHub Pages serves every file as built
#   3. copy dist into .cache/deploy, git init -b gh-pages there, commit as Robin Zhong
#   4. force push that single commit to gh-pages (old gh-pages history is replaced), print the URL
#
# Usage: bash scripts/deploy.sh [--skip-ci] [--no-push]
#   --skip-ci   publish without running scripts/ci.sh (warns, then waits 10 s so Ctrl-C can stop it)
#   --no-push   stop after the commit in .cache/deploy, to look at what would be published
# Environment: DEPLOY_REMOTE overrides the repository URL.
set -euo pipefail

REMOTE=${DEPLOY_REMOTE:-https://github.com/RobOHt/target-drift.git}
BRANCH=gh-pages
SITE_URL=https://roboht.github.io/target-drift/
AUTHOR_NAME="Robin Zhong"
AUTHOR_EMAIL="robinzhongsh2@gmail.com"

skip_ci=0
push=1
for arg in "$@"; do
  case "$arg" in
    --skip-ci) skip_ci=1 ;;
    --no-push) push=0 ;;
    -h | --help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "deploy: unknown option $arg (see --help)" >&2; exit 2 ;;
  esac
done

cd "$(dirname "${BASH_SOURCE[0]}")/.."
ROOT=$(pwd)
command -v git >/dev/null 2>&1 || { echo "deploy: git is required" >&2; exit 1; }

if [ "$skip_ci" -eq 1 ]; then
  cat >&2 <<'WARN'

  ##########################################################################
  ##  WARNING: --skip-ci                                                  ##
  ##  Deploying WITHOUT typecheck, unit, pipeline or end to end tests.    ##
  ##  The public site may be broken. Press Ctrl-C within 10 s to stop.    ##
  ##########################################################################

WARN
  sleep 10
elif ! bash scripts/ci.sh; then
  echo "deploy: scripts/ci.sh failed, nothing was published" >&2
  exit 1
fi

npm run build
[ -f dist/index.html ] || { echo "deploy: dist/index.html is missing after the build" >&2; exit 1; }
touch dist/.nojekyll

source_rev=$(git rev-parse --short HEAD 2>/dev/null || echo "no-commit")
if [ -n "$(git status --porcelain 2>/dev/null)" ]; then
  source_rev="$source_rev+dirty"
  echo "deploy: warning: uncommitted changes are being published (source $source_rev)" >&2
fi

STAGE="$ROOT/.cache/deploy"
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp -R dist/. "$STAGE/"

cd "$STAGE"
git init -q -b "$BRANCH"
git add -A
GIT_AUTHOR_NAME="$AUTHOR_NAME" GIT_AUTHOR_EMAIL="$AUTHOR_EMAIL" \
  GIT_COMMITTER_NAME="$AUTHOR_NAME" GIT_COMMITTER_EMAIL="$AUTHOR_EMAIL" \
  git commit -q -m "Deploy $source_rev ($(date -u +%Y-%m-%dT%H:%M:%SZ))"
echo "deploy: committed $(git ls-files | wc -l | tr -d ' ') files in .cache/deploy as $(git rev-parse --short HEAD)"

if [ "$push" -eq 0 ]; then
  echo "deploy: --no-push given, stopping before the push; inspect .cache/deploy"
  exit 0
fi

git push --force "$REMOTE" "$BRANCH:$BRANCH"
echo
echo "Published $source_rev to $REMOTE ($BRANCH)."
echo "Site: $SITE_URL"
echo "(Pages can take a minute to update. On the first deploy, set Settings > Pages to the gh-pages branch.)"
