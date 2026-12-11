FROM ghcr.io/home-assistant/base:latest

LABEL \
    io.hass.type="app" \
    io.hass.name="GGS Gateway" \
    io.hass.description="Spider Farmer GGS controller over Bluetooth – MQTT and 3D web app" \
    org.opencontainers.image.title="GGS Gateway" \
    org.opencontainers.image.source="https://github.com/cr0ssn0tice/Spider-Farmer-GGS-Controller-MQTT" \
    org.opencontainers.image.licenses="MIT"

# aiohttp + paho from Alpine, bleak (BlueZ over the host D-Bus) from PyPI
RUN apk add --no-cache python3 py3-pip py3-aiohttp py3-paho-mqtt \
    && python3 -m venv --system-site-packages /opt/venv \
    && /opt/venv/bin/pip install --no-cache-dir "bleak>=0.22"

COPY app /app
COPY run.sh /run.sh
RUN chmod a+x /run.sh

CMD [ "/run.sh" ]
