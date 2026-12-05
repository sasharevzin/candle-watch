#!/bin/sh
# Builds the macOS dmgs on this Mac and publishes them as a release of the public
# candle-watch-releases repo, using your gh login. Installed apps then offer the update.
# Usage: npm run release [-- patch|minor|major]   (default patch)
set -eu

RELEASES=sasharevzin/candle-watch-releases
BUMP=${1:-patch}

[ "$(uname)" = Darwin ] || { echo "Releases are built on macOS only."; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "Sign in first: gh auth login"; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "Commit or stash your changes first."; exit 1; }
git fetch -q origin main
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || { echo "HEAD must match origin/main (pull or push first)."; exit 1; }

npm test
npm run test:app

VERSION=$(npm version "$BUMP" -m "Release %s")
echo "Building $VERSION"
rm -rf dist
CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac dmg --arm64 --x64 --publish never ||
  { echo "Build failed. Undo the version bump with: git tag -d $VERSION && git reset --hard HEAD~1"; exit 1; }

git push origin HEAD:main "$VERSION"
gh release create "$VERSION" -R "$RELEASES" --title "${VERSION#v}" --notes "" --latest \
  "dist/CandleWatch-${VERSION#v}-mac-arm64.dmg" "dist/CandleWatch-${VERSION#v}-mac-x64.dmg"
echo "Published https://github.com/$RELEASES/releases/tag/$VERSION"
