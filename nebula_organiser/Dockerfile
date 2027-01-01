ARG BUILD_FROM
FROM $BUILD_FROM
# vips shrinks logos to TV size; the add-on still works without it
RUN apk add --no-cache nodejs iproute2 wireguard-tools && (apk add --no-cache wireguard-go || true) && (apk add --no-cache vips-tools || true)
COPY app /app
ENV DATA_DIR=/data PORT=8799
CMD ["node", "/app/server.js"]
