#!/bin/sh
# Freeze the host into a folder, with the Anthropic and OpenAI SDKs inside, so installing it is a
# download instead of a Python and a dependency resolve. Usage: scripts/build-host.sh [outdir]
# leaves <outdir>/plural/plural.
#
# The code is left as plain files (noarchive) instead of one zlib blob: xz packs those about twice
# as small, which is the size of the download.
set -eu
cd "$(dirname "$0")/.."
out="${1:-stage}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
# Stripping makes the download smaller, but on Windows it breaks the Python DLL, which then
# does not load ("Invalid access to memory location").
case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*) strip="" ;;
  *) strip="--strip" ;;
esac
uv run --python 3.12 --extra anthropic --extra openai --with pyinstaller sh -c '
  set -eu
  pyi-makespec --onedir $3 --name plural --specpath "$1" \
    --collect-submodules plural --collect-data plural --collect-submodules pydantic_ai \
    --collect-submodules anthropic --collect-submodules openai \
    --collect-all pydantic_monty --collect-submodules pydantic_ai_harness \
    --add-binary "$(python -c "from pydantic_monty._binary import find_monty_binary; print(find_monty_binary())"):." \
    --recursive-copy-metadata plural-agent --recursive-copy-metadata pydantic-ai-slim \
    --recursive-copy-metadata anthropic --recursive-copy-metadata openai \
    --recursive-copy-metadata mcp \
    --exclude-module hypothesis --exclude-module pytest --exclude-module tiktoken \
    --exclude-module IPython --exclude-module tkinter \
    scripts/host_entry.py >/dev/null
  sed -i.bak "s/noarchive=False/noarchive=True/" "$1/plural.spec"
  pyinstaller --noconfirm --clean --distpath "$2" --workpath "$1/build" "$1/plural.spec"
' sh "$work" "$out" "$strip"
