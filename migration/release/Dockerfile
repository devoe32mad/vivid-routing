FROM node:22-bookworm-slim
WORKDIR /app
RUN npm install --ignore-scripts --no-audit --no-fund --package-lock=false pg@8.23.1
COPY migration/workflow-job.js migration/workflow-release.js migration/read-only-audit.js ./migration/
COPY workflow/schema.js workflow/campaign-schema.js workflow/discovery-schema.js workflow/outreach-schema.js workflow/package-schema.js ./workflow/
USER node
CMD ["node", "migration/workflow-job.js"]
