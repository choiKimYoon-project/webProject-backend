FROM nginx:1.27-alpine

# HLS MIME 타입 보장 (m3u8, ts)
RUN grep -q 'm3u8' /etc/nginx/mime.types || \
    sed -i 's#^}#    application/vnd.apple.mpegurl m3u8;\n    video/mp2t ts;\n}#' /etc/nginx/mime.types

COPY nginx.conf /etc/nginx/conf.d/default.conf

# React 빌드 결과물이 생기기 전까지 보여줄 임시 페이지
# (React 빌드 후에는 dist/ 내용을 이 위치로 복사하도록 변경)
COPY html/ /usr/share/nginx/html/
