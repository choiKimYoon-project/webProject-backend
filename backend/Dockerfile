FROM node:20-alpine

# ffmpeg: 업로드된 원본 동영상을 HLS(m3u8 + ts)로 변환할 때 사용
RUN apk add --no-cache ffmpeg

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY src ./src

ENV NODE_ENV=production \
    PORT=4000 \
    STORAGE_DIR=/app/storage

# 업로드 파일 저장 위치 (Nginx 컨테이너와 같은 볼륨을 공유)
RUN mkdir -p /app/storage/videos /app/storage/documents /app/storage/images

EXPOSE 4000
CMD ["node", "src/server.js"]
