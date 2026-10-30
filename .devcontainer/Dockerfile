# The DEMO preview in GitHub Codespaces (docs/ops/demo_preview.md).
# Ubuntu 24.04 with PostgreSQL 16 from Ubuntu's own archive, and Node.js 24 (.nvmrc) from
# nodejs.org with its checksum checked. The base image (devcontainers/base:noble) is pinned to a
# digest so it cannot change unnoticed; the digest alone, because the Dev Containers tools cannot
# read a name with both a tag and a digest.
FROM mcr.microsoft.com/devcontainers/base@sha256:21e9e3275736cb3bc33a2904b279a2ab292c51fedd53c2963463627d4586c3e6

RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends postgresql-16 xz-utils \
 && rm -rf /var/lib/apt/lists/* \
 && sed -i "s/^port = .*/port = 5432/" /etc/postgresql/16/main/postgresql.conf

ARG NODE_VERSION=24.22.1
ARG NODE_SHA256=6c172a9ab6718f7b801fb5a7bd486af2ee5e32758086a04b84fcce2aa77095e6
RUN curl -fsSLo /tmp/node.tar.xz "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
 && echo "${NODE_SHA256}  /tmp/node.tar.xz" | sha256sum --check \
 && tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 --exclude=CHANGELOG.md --exclude=LICENSE --exclude=README.md \
 && rm /tmp/node.tar.xz \
 && node --version
