#!/bin/sh
# Prints a PostHog batch with today's download totals of every release, one event per release, program and platform.
# GitHub keeps only a running total per file, so a daily snapshot is what makes a graph over time possible.
# The totals count downloads, not people: updates, CI and mirrors are in them too.
# Counts Plural's own releases (plural, plural-host) and the desktop app's (plural-code: Plural-Code-<arch>.dmg and .zip).
set -eu

REPO="${GITHUB_REPOSITORY:-Plural-Organization/Plural}"
DESKTOP_REPO="${PLURAL_CODE_REPOSITORY:-Plural-Organization/plural-code}"

assets() {
  gh api --paginate "repos/$1/releases" --jq '.[] | .tag_name as $tag | .assets[] | {tag: $tag, name, downloads: .download_count}'
}

{
  assets "$REPO"
  # The desktop app's repository is public, so reading it needs no token of its own. If it cannot
  # be read (still private, or GitHub fails), Plural's own totals still go out.
  assets "$DESKTOP_REPO" || echo "skipped $DESKTOP_REPO: its releases could not be read" >&2
} |
  jq -s --arg key "$POSTHOG_KEY" '
    [ .[]
      | . + (
          (.name | capture("^(?<program>plural(-host)?)-(?<os>darwin|linux)-(?<arch>arm64|x64)\\.tar\\.(gz|xz)$"))
          // (.name | capture("^Plural-Code-(?<arch>arm64|x64)\\.(dmg|zip)$") | . + {program: "plural-code", os: "darwin"})
        ) ]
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
