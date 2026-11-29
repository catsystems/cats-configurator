#!/bin/sh
set -eu

repo=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
out="$repo/src-tauri/target/vega-log-access"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
helper_dir="$stage/payload/Library/PrivilegedHelperTools"
name=com.catsystems.vega-log-reader
mkdir -p "$out" "$helper_dir" "$stage/scripts"

xcrun clang -arch arm64 -arch x86_64 -mmacosx-version-min=10.13 \
  -Wall -Wextra -Werror -O2 \
  -framework CoreFoundation -framework IOKit -framework SystemConfiguration \
  -o "$helper_dir/$name" "$repo/src-tauri/macos/vega-log-reader.c"
codesign --force --sign "${APPLE_SIGNING_IDENTITY:--}" "$helper_dir/$name"
cat > "$stage/scripts/postinstall" <<'POSTINSTALL'
#!/bin/sh
set -eu
test "$3" = /
folder=/Library/PrivilegedHelperTools
helper="$folder/com.catsystems.vega-log-reader"
test ! -L "$folder" && test ! -L "$helper" && test -f "$helper"
test "$(stat -f '%u' "$folder")" = 0
chown root:operator "$helper"
chmod 2555 "$helper"
POSTINSTALL
chmod 755 "$stage/scripts/postinstall"

# Keep installer versions independent of the app. Earlier streaming helpers
# used the app's 2.1.0 package version.
version=2.2.0
if [ -n "${CATS_MACOS_INSTALLER_SIGNING_IDENTITY:-}" ]; then
  set -- --sign "$CATS_MACOS_INSTALLER_SIGNING_IDENTITY"
else
  set --
fi
pkgbuild --root "$stage/payload" --scripts "$stage/scripts" --install-location / \
  --identifier "$name" --version "$version" "$@" "$out/Vega Log Access.pkg"
