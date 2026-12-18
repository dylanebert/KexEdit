#!/usr/bin/env bash
set -euo pipefail

expect() {
    local expected=$1 actual
    shift
    actual=$(bash scripts/release-mode.sh "$@")
    if [[ $actual != "$expected" ]]; then
        echo "For $*: expected $expected, got $actual" >&2
        exit 1
    fi
}

expect prerelease push refs/tags/v1.0.0-next.0 1.0.0-next.0
expect stable push refs/tags/v1.0.0 1.0.0
expect rehearsal workflow_dispatch refs/heads/main 1.0.0-next.0
expect rehearsal workflow_dispatch refs/tags/v1.0.0-next.0 1.0.0-next.0
expect rehearsal workflow_dispatch refs/tags/v1.0.0 1.0.0
if error=$(bash scripts/release-mode.sh push refs/tags/v1.0.0 1.0.0-next.0 2>&1); then
    echo 'Mismatched tag was accepted' >&2
    exit 1
fi
[[ $error == *'does not match package.json version'* ]] || { echo "$error" >&2; exit 1; }
if bash scripts/release-mode.sh push refs/heads/main 1.0.0-next.0; then
    echo 'Branch push was accepted' >&2
    exit 1
fi 2>/dev/null
