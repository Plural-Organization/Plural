#!/bin/sh
# Prints a PostHog batch with today's download totals of every release, one event per release, program and platform.
# GitHub keeps only a running total per file, so a daily snapshot is what makes a graph over time possible.
# The totals count downloads, not people: updates, CI and mirrors are in them too.
set -eu

REPO="${GITHUB_REPOSITORY:-Plural-Organization/Plural}"

gh api --paginate "repos/$REPO/releases" --jq '.[] | .tag_name as $tag | .assets[] | {tag: $tag, name, downloads: .download_count}' |
  jq -s --arg key "$POSTHOG_KEY" '
    [ .[]
      | . + (.name | capture("^(?<program>plural(-host)?)-(?<os>darwin|linux)-(?<arch>arm64|x64)\\.tar\\.(gz|xz)$")) ]
    | group_by([.tag, .program, .os, .arch])
    | {
        api_key: $key,
        batch: map({
          event: "release_downloads",
          distinct_id: "github-releases",
          properties: {
            "$process_person_profile": false,
            release: .[0].tag,
            program: .[0].program,
            os: .[0].os,
            arch: .[0].arch,
            downloads: (map(.downloads) | add)
          }
        })
      }'
