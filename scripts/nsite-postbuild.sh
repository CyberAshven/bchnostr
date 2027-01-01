#!/usr/bin/env bash
#
# nsite-postbuild.sh
# ──────────────────────────────────────────────────────────────────
# Make the Shakespeare build output safe to host on nsite.lol.
#
# WHY THIS EXISTS
# ---------------
# The Shakespeare build inlines a ~33 KB Tailwind-source <style> block
# into dist/index.html, pushing the file to ~37 KB. nsite's static host
# truncates the HTML partway through that block (~5.5 KB), so the
# <script> tags that boot React are never delivered and the page never
# renders.
#
# This script moves that inline Tailwind source out of index.html into a
# separate file (app-tw.css) that the client-side Tailwind compiler
# fetches via `@import url(...)`. index.html shrinks to ~4.5 KB, well
# under the truncation point, and the app boots normally on nsite.
#
# It also writes dist/404.html (a copy of index.html) so nsite serves the
# SPA shell for deep links / client-side routes.
#
# RUN THIS AFTER EVERY BUILD, before deploying to nsite:
#   bash scripts/nsite-postbuild.sh
#
set -euo pipefail

DIST="${1:-dist}"
HTML="$DIST/index.html"
CSS="$DIST/app-tw.css"

if [ ! -f "$HTML" ]; then
  echo "error: $HTML not found — run the build first" >&2
  exit 1
fi

# ── Strip dead weight before uploading to nsite ───────────────────
# nsite stores every file as a Nostr/Blossom blob, so the smaller the
# payload the more reliably the whole site lands. Source maps alone are
# ~14 MB and are useless in production — delete them.
before=$(du -sh "$DIST" 2>/dev/null | cut -f1 || echo "?")
find "$DIST" -name '*.map' -delete
after=$(du -sh "$DIST" 2>/dev/null | cut -f1 || echo "?")
echo "nsite-postbuild: deleted source maps ($before -> $after)"

# Already processed? (stub import present) → just refresh 404.html and exit.
if grep -q 'app-tw.css' "$HTML"; then
  echo "nsite-postbuild: index.html already split — skipping extraction"
  cp "$HTML" "$DIST/404.html"
  echo "nsite-postbuild: refreshed 404.html"
  exit 0
fi

OPEN='<style type="text/tailwindcss">'

if ! grep -q "$OPEN" "$HTML"; then
  echo "nsite-postbuild: no inline tailwind <style> block found — nothing to do"
  cp "$HTML" "$DIST/404.html"
  exit 0
fi

# Split index.html into:
#   out_head.html  — everything up to and including a tiny replacement stub
#   out_tw.css     — the extracted Tailwind source (inner text of the style block)
#   out_tail.html  — everything after </style> (scripts, body, etc.)
#
# The replacement stub imports Tailwind itself plus the externalised source.
# NOTE: tw-animate-css is already expanded inline inside the extracted CSS,
# so the stub must NOT `@import "tw-animate-css"` (the browser compiler
# cannot resolve that bare specifier and throws).
awk -v open="$OPEN" '
  BEGIN { mode="pre" }
  mode=="pre" {
    idx=index($0, open)
    if (idx>0) {
      pre=substr($0, 1, idx-1)
      rest=substr($0, idx+length(open))
      print pre "<style type=\"text/tailwindcss\">@import \"tailwindcss\";@import url(\"/app-tw.css\");</style>" > "/tmp/nsite_head.html"
      css=rest "\n"
      mode="css"
      next
    }
    print $0 > "/tmp/nsite_head.html"
    next
  }
  mode=="css" {
    e=index($0, "</style>")
    if (e>0) {
      css=css substr($0, 1, e-1)
      tail=substr($0, e+length("</style>"))
      printf "%s", css > "/tmp/nsite_tw.css"
      print tail > "/tmp/nsite_tail.html"
      mode="post"
      next
    }
    css=css $0 "\n"
    next
  }
  mode=="post" { print $0 > "/tmp/nsite_tail.html" }
' "$HTML"

# The extracted CSS starts with `@import "tailwindcss";` (now redundant —
# it lives in the stub). Drop that leading occurrence to avoid a double
# import of the whole framework.
sed '1s/^@import "tailwindcss";//' /tmp/nsite_tw.css > "$CSS"

# Reassemble the slimmed-down index.html.
cat /tmp/nsite_head.html /tmp/nsite_tail.html > "$HTML"

# SPA fallback for nsite: unknown routes serve the shell.
cp "$HTML" "$DIST/404.html"

echo "nsite-postbuild: done"
echo "  index.html : $(wc -c < "$HTML") bytes"
echo "  app-tw.css : $(wc -c < "$CSS") bytes"
echo "  404.html   : copied from index.html"
