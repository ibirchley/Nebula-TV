ARG BUILD_FROM
FROM $BUILD_FROM
RUN apk add --no-cache nodejs
COPY app /app
ENV DATA_DIR=/data PORT=8799
CMD ["node", "/app/server.js"]
