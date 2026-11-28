#!/bin/sh
# One counted local run: the unminified bundle, then the minified one. $1 = run label.
set -e
node build.mjs > /tmp/scope-facet-kernel/$1-build.json
node run-local.mjs --label "$1" | grep -v '"substrat":"invocation"'
node build.mjs --minify > /tmp/scope-facet-kernel/$1-min-build.json
node run-local.mjs --label "$1-min" | grep -v '"substrat":"invocation"'
uptime
