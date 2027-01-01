#!/usr/bin/env bash
# Called only after all Bun packages have been built on main.
set -euo pipefail

version="$(sed -nE "s/^[[:space:]]*VERSION: '([^']+)'.*/\1/p" danmu_api/configs/globals.js)"
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
  echo "::error::Invalid globals.VERSION: $version"
  exit 1
fi
tag="v$version"
commit="$(git rev-parse HEAD)"
# Never overwrite a published release. Treat permission or network failures
# differently from a missing release.
if release="$(gh release view "$tag" --json isDraft --jq .isDraft 2>&1)"; then
  if [[ "$release" == false ]]; then
    echo "$tag already published; keeping its assets unchanged"
    if [[ "${1:-}" == --check ]]; then echo "publish=false" >> "$GITHUB_OUTPUT"; fi
    exit 0
  fi
  echo "::error::$tag has an existing draft; resolve it before publishing"
  exit 1
elif [[ "$release" != *"release not found"* && "$release" != *"HTTP 404"* ]]; then
  echo "::error::Cannot check $tag: $release"
  exit 1
fi

if [[ "${1:-}" == --check ]]; then
  echo "publish=true" >> "$GITHUB_OUTPUT"
  exit 0
fi

git fetch --tags origin
if git show-ref --verify --quiet "refs/tags/$tag"; then
  if [[ "$(git rev-parse "$tag^{commit}")" != "$commit" ]]; then
    echo "::error::$tag already points at another commit"
    exit 1
  fi
  target=(--verify-tag)
else
  # gh creates the tag at this exact commit when publishing the release.
  target=(--target "$commit")
fi

# Validate the exact expected files, and check their checksums before publishing.
assets=()
for name in linux-x64-baseline linux-arm64 linux-x64-musl-baseline linux-arm64-musl windows-x64-baseline darwin-x64-baseline darwin-arm64; do
  file="danmu-api-$name.tar.gz"
  [[ "$name" != windows-* ]] || file="danmu-api-$name.exe"
  (cd bun-packages && test -s "$file" && sha256sum --check --strict "$file.sha256")
  assets+=("bun-packages/$file" "bun-packages/$file.sha256")
done

# Generate release notes from the last reachable version tag. On the first
# release, use the initial commit as the starting point (if history permits).
prev="$(git describe --tags --abbrev=0 --match 'v[0-9]*' --exclude "$tag" HEAD 2>/dev/null || true)"
if [[ -z "$prev" ]]; then
  prev="$(git rev-list --max-parents=0 HEAD | tail -n1)"
fi
notes_file="$(mktemp)"
trap 'rm -f "$notes_file"' EXIT
env -u GH_TOKEN -u GITHUB_TOKEN pnpm dlx changelogen@0.6.2 --dir "$PWD" --from "$prev" --to "$commit" --noAuthors --output "$notes_file"
# changelogen writes a generic heading; remove it from the release body.
sed -i '1{/^# Changelog$/d}' "$notes_file"
if [[ ! -s "$notes_file" ]]; then
  echo "danmu_api $version" > "$notes_file"
fi
prerelease=()
[[ "$version" != *-* ]] || prerelease=(--prerelease)
gh release create "$tag" "${assets[@]}" "${target[@]}" "${prerelease[@]}" --title "$tag" --notes-file "$notes_file"
