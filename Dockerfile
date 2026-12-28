FROM node:24-bookworm-slim AS inventory-build
WORKDIR /build/inventory
COPY inventory/ ./
RUN npm install --omit=dev --no-audit --no-fund && npm test
FROM python:3.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 libatomic1 ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=inventory-build /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY app/ ./app/
COPY --from=inventory-build /build/inventory ./inventory/
ENV INVENTORY_ENABLED=1 PYTHONUNBUFFERED=1
CMD ["sh","-c","exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-10000}"]
