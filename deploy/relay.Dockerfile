FROM python:3.12-slim@sha256:d348349087e79cfc52b4a3eda389c62ff9cee8f71f01cafb9e0f4e3e7eb70c14
COPY --from=ghcr.io/astral-sh/uv:0.9.11@sha256:5aa820129de0a600924f166aec9cb51613b15b68f1dcd2a02f31a500d2ede568 /uv /bin/uv
# The base image lags behind Debian's security fixes by days; take them now.
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --create-home --uid 10001 plural
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy PATH="/app/.venv/bin:$PATH" PORT=8787 PLURAL_RELAY_BIND=0.0.0.0 PLURAL_RELAY_PROXY_HOPS=1 PLURAL_RELAY_ROOM_KEYS=/data/rooms.db
COPY pyproject.toml uv.lock README.md ./
COPY src ./src
RUN uv sync --frozen --no-dev
RUN mkdir -p /data && chown plural /data
USER plural
EXPOSE 8787
CMD ["plural", "relay"]
