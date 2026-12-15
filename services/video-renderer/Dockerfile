# The report video renderer (private Railway service): Chromium + ffmpeg + the brand fonts.
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg fontconfig fonts-noto-core curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

# Engosoft's fonts: Almarai (Arabic) and Plus Jakarta Sans (Latin), so a render never waits on Google Fonts.
RUN mkdir -p /usr/share/fonts/truetype/brand && cd /usr/share/fonts/truetype/brand \
 && for w in Regular Bold ExtraBold; do curl -fsSLo "Almarai-$w.ttf" "https://github.com/google/fonts/raw/main/ofl/almarai/Almarai-$w.ttf"; done \
 && curl -fsSLo PlusJakartaSans.ttf "https://github.com/google/fonts/raw/main/ofl/plusjakartasans/PlusJakartaSans%5Bwght%5D.ttf" \
 && fc-cache -f

WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund && npx playwright-core install --with-deps chromium && rm -rf /var/lib/apt/lists/*
COPY server.js ./

ENV PORT=8080 NODE_ENV=production
EXPOSE 8080
CMD ["node", "server.js"]
