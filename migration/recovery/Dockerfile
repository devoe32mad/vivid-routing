FROM node:22-bookworm-slim AS dependencies
WORKDIR /deps
RUN npm install --ignore-scripts --no-audit --no-fund --package-lock=false pg@8.23.1
FROM postgres:18-bookworm
COPY --from=dependencies /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=dependencies /deps/node_modules ./node_modules
COPY migration/recovery-job.js migration/preservation.js migration/read-only-audit.js migration/workflow-release.js ./migration/
COPY workflow/schema.js workflow/campaign-schema.js workflow/discovery-schema.js workflow/outreach-schema.js workflow/package-schema.js ./workflow/
USER postgres
ENTRYPOINT ["node", "migration/recovery-job.js"]
