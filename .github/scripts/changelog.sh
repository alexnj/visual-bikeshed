#!/bin/sh
# A version's section of CHANGELOG.md, headed "## <version>", newest first.
#
#   changelog.sh has <version>          succeeds when it has the version's section
#   changelog.sh get <version>          prints the section, without its heading
#   changelog.sh add <version> <file>   puts the Markdown in <file> above the
#                                       newest section, as the version's
set -eu
f=CHANGELOG.md

case "${1:-}" in
  has)
    grep -qxF "## $2" "$f" ;;
  get)
    awk -v h="## $2" '$0 == h { on = 1; next } on && /^## / { exit } on' "$f" \
      | sed -e '/./,$!d' | awk '{ a[NR] = $0 } /./ { n = NR } END { for (i = 1; i <= n; i++) print a[i] }' ;;
  add)
    awk -v h="## $2" -v body="$3" '
      function section() { print h; print ""; while ((getline l < body) > 0) print l; print ""; done = 1 }
      !done && /^## / { section() }
      { print }
      END { if (!done) { print ""; section() } }' "$f" > "$f.new"
    mv "$f.new" "$f" ;;
  *)
    echo "usage: changelog.sh has <version> | get <version> | add <version> <file>" >&2
    exit 2 ;;
esac
