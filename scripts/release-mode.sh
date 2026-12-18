#!/usr/bin/env bash
set -euo pipefail

event=$1
ref=$2
version=$3
number='(0|[1-9][0-9]*)'
if [[ ! $version =~ ^$number\.$number\.$number(-next\.$number)?$ ]]; then
    echo "Unsupported release version: $version" >&2
    exit 1
fi

case "$event:$ref" in
    workflow_dispatch:*) echo rehearsal ;;
    push:refs/tags/v*)
        if [[ $ref != "refs/tags/v$version" ]]; then
            echo "Tag $ref does not match package.json version $version" >&2
            exit 1
        fi
        if [[ $version == *-next.* ]]; then
            echo prerelease
        else
            echo stable
        fi ;;
    *) echo "Not a release event: $event $ref" >&2; exit 1 ;;
esac
