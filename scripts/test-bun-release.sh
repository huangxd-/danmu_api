#!/usr/bin/env bash
# No network, token, real tags or Release calls: all GitHub and npm CLI actions
# are mocked in a temporary repository.
set -euo pipefail
script="$(cd "$(dirname "$0")" && pwd)/publish-bun-release.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
git init --bare -q "$tmp/origin.git"
git init -q "$tmp/repo"
cd "$tmp/repo"
git config user.name 'Release fixture'
git config user.email 'fixture@example.invalid'
git config commit.gpgsign false
git config tag.gpgsign false
git remote add origin "$tmp/origin.git"
mkdir -p danmu_api/configs bun-packages "$tmp/bin"
printf "  VERSION: '1.0.0',\n" > danmu_api/configs/globals.js
git add .
git commit -qm 'feat: initial version'
git tag v1.0.0
printf "  VERSION: '1.1.0',\n" > danmu_api/configs/globals.js
git commit -qam 'fix: next version'
git push -q origin HEAD --tags

for name in linux-x64-baseline linux-arm64 linux-x64-musl-baseline linux-arm64-musl windows-x64-baseline darwin-x64-baseline darwin-arm64; do
  file="danmu-api-$name.tar.gz"
  [[ "$name" != windows-* ]] || file="danmu-api-$name.exe"
  (cd bun-packages && printf '%s\n' "$name" > "$file" && sha256sum "$file" > "$file.sha256")
done
export GITHUB_OUTPUT="$tmp/output" MOCK_LOG="$tmp/log"
export PATH="$tmp/bin:$PATH"
cat > "$tmp/bin/gh" <<'MOCK'
#!/usr/bin/env bash
set -eu
if [[ "$1 $2" == 'release view' ]]; then
  case "${MOCK_RELEASE:-missing}" in
    published) echo false;;
    draft) echo true;;
    forbidden) echo 'HTTP 403' >&2; exit 1;;
    missing) echo 'release not found' >&2; exit 1;;
    *) exit 2;;
  esac
elif [[ "$1 $2" == 'release create' ]]; then
  printf '%s\n' "$@" >> "$MOCK_LOG"
else
  exit 2
fi
MOCK
cat > "$tmp/bin/pnpm" <<'MOCK'
#!/usr/bin/env bash
set -eu
printf '%s\n' "$@" >> "$MOCK_LOG"
while (($#)); do
  if [[ "$1" == --output ]]; then
    printf '# Changelog\n\n## Fixes\n- fixture\n' > "$2"
    exit 0
  fi
  shift
done
exit 1
MOCK
chmod +x "$tmp/bin/"*
expect_fail() {
  if "$@"; then
    echo "Expected command to fail: $*" >&2
    exit 1
  fi
}

: > "$MOCK_LOG"
MOCK_RELEASE=published bash "$script" --check
grep -qx 'publish=false' "$GITHUB_OUTPUT"
MOCK_RELEASE=published bash "$script"
test ! -s "$MOCK_LOG"
: > "$GITHUB_OUTPUT"
bash "$script" --check
grep -qx 'publish=true' "$GITHUB_OUTPUT"
expect_fail env MOCK_RELEASE=draft bash "$script"
expect_fail env MOCK_RELEASE=forbidden bash "$script"

bash "$script"
grep -qx 'changelogen@0.6.2' "$MOCK_LOG"
grep -qx 'v1.0.0' "$MOCK_LOG"
grep -qx 'v1.1.0' "$MOCK_LOG"
grep -qx 'bun-packages/danmu-api-linux-arm64-musl.tar.gz' "$MOCK_LOG"
grep -qx -- '--target' "$MOCK_LOG"
grep -qx "$(git rev-parse HEAD)" "$MOCK_LOG"

: > "$MOCK_LOG"
git tag v1.1.0
bash "$script"
grep -qx -- '--verify-tag' "$MOCK_LOG"
: > "$MOCK_LOG"
mv bun-packages/danmu-api-linux-arm64-musl.tar.gz "$tmp/missing"
expect_fail bash "$script"
test ! -s "$MOCK_LOG"
mv "$tmp/missing" bun-packages/danmu-api-linux-arm64-musl.tar.gz
git tag -f v1.1.0 HEAD^ > /dev/null
expect_fail bash "$script"
test ! -s "$MOCK_LOG"
printf "  VERSION: 'bad',\n" > danmu_api/configs/globals.js
expect_fail bash "$script"
test ! -s "$MOCK_LOG"
echo 'Bun release guards passed'
