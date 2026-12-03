FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app

# LibreOffice turns signed Word reports into PDFs. The Liberation, Carlito and
# Caladea fonts take the place of Arial, Calibri and Cambria at the same widths.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libreoffice-writer-nogui fonts-liberation fonts-crosextra-carlito fonts-crosextra-caladea \
 && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY scripts ./scripts
COPY db ./db
COPY public ./public
COPY templates ./templates

# Fail the build, not the first signature, if a report cannot be made into a PDF.
RUN node scripts/check-pdf.js

USER node
EXPOSE 8080
CMD ["node", "src/server.js"]
