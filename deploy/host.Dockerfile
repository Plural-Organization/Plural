# The same uv is on Docker Hub as astral/uv, for a network that cannot reach ghcr.io.
ARG UV_IMAGE=ghcr.io/astral-sh/uv:0.9.11@sha256:5aa820129de0a600924f166aec9cb51613b15b68f1dcd2a02f31a500d2ede568
FROM ${UV_IMAGE} AS uv

FROM python:3.12-slim@sha256:d348349087e79cfc52b4a3eda389c62ff9cee8f71f01cafb9e0f4e3e7eb70c14
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && apt-get install -y --no-install-recommends git openssh-client ca-certificates curl ripgrep \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --create-home --uid 10001 plural \
 && mkdir /data && chown plural /data
COPY --from=uv /uv /bin/uv
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy PATH="/app/.venv/bin:$PATH" PLURAL_DATA_DIR=/data
COPY pyproject.toml uv.lock README.md ./
COPY src ./src
RUN uv sync --frozen --no-dev --all-extras
COPY deploy/host-entrypoint.sh /usr/local/bin/plural-host-entrypoint
RUN chmod +x /usr/local/bin/plural-host-entrypoint
USER plural
VOLUME /data
ENTRYPOINT ["plural-host-entrypoint"]
