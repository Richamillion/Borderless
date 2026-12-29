# Pinned base image: Python standard library only, no pip packages to break on updates.
FROM python:3.13.18-slim-trixie

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    DATA_DIR=/data \
    PORT=8080

WORKDIR /app
COPY app/ /app/
# The GPL-3.0 license text travels with the image
COPY LICENSE /app/LICENSE
# Owned by nobody:users (99:100), the usual Unraid appdata owner, instead of open to everyone
RUN mkdir -p /data && chown 99:100 /data && chmod 0750 /data
USER 99:100

EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import os,urllib.request;urllib.request.urlopen('http://127.0.0.1:%s/healthz'%os.environ.get('PORT','8080'),timeout=4)" || exit 1

CMD ["python", "/app/server.py"]
