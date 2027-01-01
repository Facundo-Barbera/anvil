FROM public.ecr.aws/docker/library/node:22-slim
# It keeps a connection for longer than the load balancer does, which would otherwise use one that has just ended.
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000 KEEP_ALIVE_TIMEOUT=125000
WORKDIR /app
COPY --chown=node:node .next/standalone ./
COPY --chown=node:node .next/static apps/web/.next/static
COPY --chown=node:node public apps/web/public
USER node
CMD ["node", "apps/web/server.js"]
