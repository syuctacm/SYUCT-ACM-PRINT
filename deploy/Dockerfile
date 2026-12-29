FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PRINT_DATA=/data PRINT_WEB=/downloads
WORKDIR /app
COPY server/requirements.txt .
RUN --mount=type=bind,source=wheels,target=/wheels,readonly \
    if ls /wheels/*.whl > /dev/null 2>&1; then set -- --no-index --find-links /wheels; else set --; fi && \
    python -m pip install --disable-pip-version-check --no-cache-dir --only-binary=:all: "$@" -r requirements.txt
COPY server/*.py server/schema.sql ./server/
USER 10001:10001
CMD ["python","-m","uvicorn","server.app:create","--factory","--no-access-log","--no-proxy-headers","--host","0.0.0.0","--port","8000","--limit-concurrency","40"]
