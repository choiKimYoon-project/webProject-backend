FROM mongo:8.0

# /docker-entrypoint-initdb.d 안의 스크립트는 "데이터 볼륨이 비어 있을 때(최초 1회)"
# 파일명 순서대로 실행된다.
COPY init/ /docker-entrypoint-initdb.d/
