#!/bin/sh
# Prints a PostHog batch with today's download totals of every release, one event per release, program and platform.
# GitHub keeps only a running total per file, so a daily snapshot is what makes a graph over time possible.
# The totals count downloads, not people: updates, CI and mirrors are in them too.
# Programs: plural and plural-host (tarballs) and the desktop app, plural-code (Plural-Code-<arch>.dmg and .zip
# for a Mac, .deb and .AppImage for Linux, where the package's name for x64 is amd64 or x86_64, and
# .exe for Windows).
# Up to 0.4.9 `plural` was the terminal client and `plural-host` the engine; from 0.4.10 `plural` is the engine.
set -eu

REPO="${GITHUB_REPOSITORY:-Plural-Organization/Plural}"

gh api --paginate "repos/$REPO/releases" --jq '.[] | .tag_name as $tag | .assets[] | {tag: $tag, name, downloads: .download_count}' |
  jq -s --arg key "$POSTHOG_KEY" '
    [ .[]
      | . + (
          (.name | capture("^(?<program>plural(-host)?)-(?<os>darwin|linux|windows)-(?<arch>arm64|x64)\\.tar\\.(gz|xz)$"))
          // (.name | capture("^Plural-Code-(?<arch>arm64|x64)\\.(dmg|zip)$") | . + {program: "plural-code", os: "darwin"})
          // (.name | capture("^Plural-Code-(?<arch>arm64|amd64|x86_64)\\.(deb|AppImage)$")
              | {program: "plural-code", os: "linux", arch: (if .arch == "arm64" then "arm64" else "x64" end)})
          // (.name | capture("^Plural-Code-(?<arch>arm64|x64)\\.exe$") | . + {program: "plural-code", os: "windows"})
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
