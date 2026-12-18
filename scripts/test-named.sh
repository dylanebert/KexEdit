#!/usr/bin/env bash
set -euo pipefail

cargo_args=()
while [[ $# -gt 0 && $1 != -- ]]; do
    cargo_args+=("$1")
    shift
done
if (( $# < 2 )); then
    echo 'Usage: bash scripts/test-named.sh CARGO_TEST_ARGS -- TEST_NAME ...' >&2
    exit 2
fi
shift

# Exact filters select at most one case per name in the requested test binary.
# libtest itself succeeds when filters match nothing or only ignored tests.
result=$(cargo test "${cargo_args[@]}" -- --exact "$@") || {
    printf '%s\n' "$result"
    exit 1
}
printf '%s\n' "$result"
if ! grep -Eq "^test result: ok\. $# passed; 0 failed; 0 ignored;" <<< "$result"; then
    printf 'Required native tests did not all run and pass: %s\n' "$*" >&2
    exit 1
fi
