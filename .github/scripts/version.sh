#!/bin/sh
# The extension's versions, for the workflows. Versions are plain x.y.z, and
# each release is tagged v<version>.
#
#   version.sh last-tag         the newest release's tag, or nothing
#   version.sh released <ref>   the newest version taken: the last tag's, or
#                               <ref>'s package.json, if that's above it
#   version.sh above <a> <b>    succeeds when version a is above version b
#   version.sh next <version>   the version with its patch bumped
set -eu

newest() { grep . | sort -V | tail -n 1; }

last_tag() { git tag -l 'v[0-9]*' | newest || true; }

case "${1:-}" in
  last-tag)
    last_tag ;;
  released)
    tag=$(last_tag)
    at_ref=$(git show "$2:package.json" | node -p 'JSON.parse(require("fs").readFileSync(0)).version')
    printf '%s\n%s\n' "${tag#v}" "$at_ref" | newest ;;
  above)
    [ "$2" != "$3" ] && [ "$(printf '%s\n%s\n' "$2" "$3" | newest)" = "$2" ] ;;
  next)
    printf '%s\n' "$2" | awk -F. '{ printf "%d.%d.%d\n", $1, $2, $3 + 1 }' ;;
  *)
    echo "usage: version.sh last-tag | released <ref> | above <a> <b> | next <version>" >&2
    exit 2 ;;
esac
