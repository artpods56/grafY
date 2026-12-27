FROM nginx:1.28-alpine

COPY infra/docker/gateway/nginx.conf /etc/nginx/nginx.conf
COPY --chmod=0555 infra/docker/gateway/15-grafy-upload-limit.sh /docker-entrypoint.d/
RUN mkdir -p /etc/nginx/grafy-limits && /docker-entrypoint.d/15-grafy-upload-limit.sh
