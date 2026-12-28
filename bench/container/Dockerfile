# The benchmark's machine (docs/architecture.md, "Benchmark container"): node, git and Claude Code
# at pinned versions, with what their sandboxes need (bubblewrap, socat) and what the harness calls
# (lsof, ps). It holds nothing of this repo: run.sh mounts the checkout read-only. Build it only
# through run.sh, which passes the user's own uid so the mounted results folder is writable.
# node:26-trixie-slim, amd64 and arm64.
FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    bubblewrap ca-certificates git jq lsof procps ripgrep socat \
  && rm -rf /var/lib/apt/lists/*

# Every attempt in both arms runs this version; run.json records it.
RUN npm install --global --no-fund --no-audit @anthropic-ai/claude-code@2.1.354 \
  && npm cache clean --force && claude --version

# The base image's own user goes, so any uid from 500 up is free.
ARG BENCH_UID=1000
RUN userdel --remove node \
  && useradd --uid "$BENCH_UID" --create-home --home-dir /home/bench --shell /bin/bash bench \
  && mkdir -p /home/bench/iStack /home/bench/results && chown bench /home/bench/* \
  && touch /etc/istack-bench-container

USER bench
WORKDIR /home/bench
ENV LANG=C.UTF-8 USER=bench LOGNAME=bench SHELL=/bin/bash
