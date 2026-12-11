#!/usr/bin/with-contenv bashio
# GGS Gateway – Home Assistant app entry point
bashio::log.info "Starting GGS Gateway $(bashio::addon.version)"
if ! bashio::services.available "mqtt" && ! bashio::config.has_value "mqtt_host"; then
  bashio::log.warning "No MQTT broker: install the Mosquitto broker app or set mqtt_host – the web app works anyway"
fi
export GGS_INGRESS_PORT="$(bashio::addon.ingress_port)"
cd /app || exit 1
exec /opt/venv/bin/python -m ggs_gateway --mode homeassistant --webroot /app/webapp --data /data
