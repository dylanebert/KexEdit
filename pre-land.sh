#!/usr/bin/env bash
set -euo pipefail

base=
if [[ ${1:-} != --full ]]; then
    upstream='@{upstream}'
    base=$(git merge-base "${1:-$upstream}" HEAD 2>/dev/null) || base=
fi
plan=$(bash checks.sh plan "$base" HEAD)
# The planner emits only fixed tier names.
bash checks.sh run-local $plan
