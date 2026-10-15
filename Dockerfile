# llacer in a container: `llacer serve` with the web app built in. See docs/container.md.
#
#   docker build -t llacer .
#   docker run -it --rm -v llacer-data:/data llacer init          # once: the vault and its passphrase
#   docker run -d --name llacer -p 8080:8080 -v llacer-data:/data \
#     -e LLACER_PUBLIC_ORIGIN=https://llacer.example.com -e LLACER_BEHIND_PROXY=true \
#     -e CLAUDE_CODE_OAUTH_TOKEN llacer        # or -e ANTHROPIC_API_KEY, or both
#
# Node 24 runs the TypeScript directly, so the server needs no build; only web/ is built.

FROM node:24-slim AS web
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
# The web app shares its API types with the server.
COPY src/shared/ /app/src/shared/
RUN npm run build

FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
# Claude Code, so chat can run on the operator's own Claude subscription: pass a token from
# `claude setup-token` as CLAUDE_CODE_OAUTH_TOKEN at run time. Without one it reports itself
# signed out and the API key (if any) is the fallback. Pinned; the image is rebuilt to update it.
ARG CLAUDE_CODE_VERSION=2.1.294
RUN npm install -g --no-audit --no-fund @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} && npm cache clean --force
ENV DISABLE_AUTOUPDATER=1
COPY LICENSE ./
COPY bin/ bin/
COPY src/ src/
# The chat's system prompts are built from the skills.
COPY skills/ skills/
COPY --from=web /app/web/dist web/dist

# Everything llacer keeps goes on one volume: the vault, and the app folder beside it
# (passkeys, sign-ins, the unlock log). The search index is a cache, rebuilt at start on the
# container's own disk (SQLite doesn't belong on a network share such as Azure Files).
RUN mkdir -p /data && chown node:node /data
VOLUME /data
ENV PORT=8080 \
    LLACER_VAULT=/data/vault \
    LLACER_DATA=/data/app \
    LLACER_LOG_FORMAT=json
USER node
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/healthz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

# Node prints an ExperimentalWarning for the passkey library's Web Crypto use; keep stderr to real errors.
ENTRYPOINT ["node", "--disable-warning=ExperimentalWarning", "src/cli/llacer.ts"]
CMD ["serve", "--no-open"]
