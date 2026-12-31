# Use Node 20 LTS (discord.js requires Node >=18; 20 is the current LTS)
FROM node:20-alpine

# Install su-exec for privilege dropping in entrypoint
RUN apk add --no-cache su-exec

# Create app directory
WORKDIR /usr/src/app

# Install dependencies
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Copy source
COPY . .

# Create non-root user and set ownership
RUN addgroup -S app && adduser -S -G app app && \
    chown -R app:app /usr/src/app && \
    chmod -R 755 /usr/src/app

EXPOSE 8282

# Docker metadata
LABEL org.opencontainers.image.title="Questorr" \
      org.opencontainers.image.description="A self-hosted Discord bot for Jellyfin media requests via Seerr" \
      org.opencontainers.image.url="https://github.com/Jellyforge-Dev/Questorr" \
      org.opencontainers.image.documentation="https://github.com/Jellyforge-Dev/Questorr/blob/main/README.md" \
      org.opencontainers.image.source="https://github.com/Jellyforge-Dev/Questorr" \
      org.opencontainers.image.base.name="docker.io/library/node:20-alpine" \
      org.opencontainers.image.icon="https://raw.githubusercontent.com/Jellyforge-Dev/Questorr/main/assets/logo.png" \
      org.unraid.icon="https://raw.githubusercontent.com/Jellyforge-Dev/Questorr/main/assets/logo.png" \
      org.unraid.category="MediaServer:Other" \
      org.unraid.support="https://github.com/Jellyforge-Dev/Questorr/issues" \
      org.unraid.webui="http://[IP]:[PORT:8282]" \
      org.unraid.volume.config="/usr/src/app/config" \
      webui.port="8282" \
      webui.protocol="http"

# Production mode
ENV NODE_ENV=production

# Create config directory for persistent storage
RUN mkdir -p /usr/src/app/config && chown app:app /usr/src/app/config
VOLUME ["/usr/src/app/config"]

# Container health check (Portainer / Docker / Uptime Kuma). Hits the public
# /api/health endpoint; healthy = the Questorr web server is responding.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "require('http').get('http://127.0.0.1:'+(process.env.WEBHOOK_PORT||8282)+'/api/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

# Entrypoint fixes mounted volume permissions then drops to non-root user
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh
ENTRYPOINT ["/entrypoint.sh"]
CMD ["node", "app.js"]

# Set by the GitHub workflow. At the end, so that they do not invalidate the cache.
ARG VERSION=local
ARG REVISION=unknown
ARG CREATED=unknown
LABEL org.opencontainers.image.version="$VERSION" \
      org.opencontainers.image.revision="$REVISION" \
      org.opencontainers.image.created="$CREATED"
