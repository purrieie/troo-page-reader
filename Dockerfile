FROM mcr.microsoft.com/playwright:v1.65.0-noble
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY server.mjs page-fns.mjs ./
ENV HOME=/tmp PORT=7860 NODE_ENV=production
EXPOSE 7860
CMD ["node", "server.mjs"]
