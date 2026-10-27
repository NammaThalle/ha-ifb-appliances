"""The IFB Washer Cloud integration."""

from __future__ import annotations

import logging
from typing import Dict

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryAuthFailed
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .const import (
    CONF_CALLING_CODE,
    CONF_DEVICE_NAME,
    CONF_MAC,
    CONF_OAUTH_CLIENT_ID,
    CONF_PASSWORD,
    CONF_PHONE,
    CONF_REFRESH_TOKEN,
    CONF_TOKEN,
    CONF_USER_ID,
    CONF_MQTT_CLIENT_ID,
    CONF_MQTT_BACKOFF,
    CONF_SCAN_INTERVAL_RUNNING,
    CONF_SCAN_INTERVAL_IDLE,
    DEFAULT_MQTT_BACKOFF,
    DEFAULT_SCAN_INTERVAL_RUNNING,
    DEFAULT_SCAN_INTERVAL_IDLE,
    DOMAIN,
    PLATFORMS,
)
from .coordinator import IfbWasherCoordinator

try:
    from .ifb_cloud.client import IfbAuthError, IfbCloudClient
    from .ifb_cloud.models import IfbDevice
except ImportError:
    from ifb_cloud.client import IfbAuthError, IfbCloudClient
    from ifb_cloud.models import IfbDevice

_LOGGER = logging.getLogger(__name__)


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up IFB Washer Cloud from a config entry."""
    session = async_get_clientsession(hass)
    token = entry.data.get(CONF_TOKEN)
    user_id = entry.data.get(CONF_USER_ID)
    cloud_token = entry.data.get("cloud_token")
    refresh_token = entry.data.get(CONF_REFRESH_TOKEN)
    oauth_client_id = entry.data.get(CONF_OAUTH_CLIENT_ID)
    mqtt_client_id = entry.options.get(CONF_MQTT_CLIENT_ID) or entry.data.get(CONF_MQTT_CLIENT_ID)

    def _on_token_update(new_token: str, new_refresh_token: str | None) -> None:
        updated_data = {
            **entry.data,
            CONF_TOKEN: new_token,
            "cloud_token": new_token,
        }
        if new_refresh_token:
            updated_data[CONF_REFRESH_TOKEN] = new_refresh_token
        hass.config_entries.async_update_entry(entry, data=updated_data)

    client = IfbCloudClient(
        token=token,
        cloud_token=cloud_token,
        refresh_token=refresh_token,
        oauth_client_id=oauth_client_id,
        token_update_callback=_on_token_update,
        mqtt_client_id=mqtt_client_id,
        user_id=user_id,
        session=session,
    )

    # If token expired or not stored, perform re-authentication
    if not token and entry.data.get(CONF_PHONE) and entry.data.get(CONF_PASSWORD):
        await client.login_with_password(
            phone_or_email=entry.data[CONF_PHONE],
            password=entry.data[CONF_PASSWORD],
            calling_code=entry.data.get(CONF_CALLING_CODE, "+91"),
        )

    # Ensure we have a server-assigned MQTT client ID (avoids MAC collision with washer).
    # This is the same call AppliancesFragment.checkAndGenerateMqttClientId() makes.
    if not mqtt_client_id and client.token:
        fetched = await client.fetch_mqtt_client_id()
        if fetched:
            _LOGGER.debug("Obtained MQTT client_id from server: %s", fetched)
            # Persist it so it survives HA restarts
            hass.config_entries.async_update_entry(
                entry,
                data={**entry.data, "mqtt_client_id": fetched},
            )

    # Discover all appliances (using cloud catalog or user-configured MAC)
    fallback_mac = entry.data.get(CONF_MAC) or entry.options.get(CONF_MAC)
    fallback_name = entry.data.get(CONF_DEVICE_NAME) or entry.options.get(CONF_DEVICE_NAME)
    fallback_serial = entry.data.get("serial")
    try:
        device_list = await client.get_all_devices(
            fallback_mac=fallback_mac,
            fallback_name=fallback_name,
            fallback_serial=fallback_serial,
        )
    except IfbAuthError as err:
        raise ConfigEntryAuthFailed(f"IFB Cloud authentication expired: {err}") from err
    devices: Dict[str, IfbDevice] = {d.mac: d for d in device_list}

    initial_settings: Dict[str, Dict[str, int]] = {}
    for mac in devices:
        initial_settings[mac] = {
            "program": 14,
            "temp": 3,
            "spin": 4,
            "dry": 0,
        }

    scan_idle = entry.options.get(CONF_SCAN_INTERVAL_IDLE, DEFAULT_SCAN_INTERVAL_IDLE)
    scan_running = entry.options.get(CONF_SCAN_INTERVAL_RUNNING, DEFAULT_SCAN_INTERVAL_RUNNING)
    backoff = entry.options.get(CONF_MQTT_BACKOFF, DEFAULT_MQTT_BACKOFF)

    client.set_phone_app_backoff(backoff)

    coordinator = IfbWasherCoordinator(
        hass,
        client,
        devices,
        settings=initial_settings,
        scan_interval_idle=scan_idle,
        scan_interval_running=scan_running,
    )
    await coordinator.async_config_entry_first_refresh()

    # If first refresh received live machine state, synchronize initial settings
    for mac in devices:
        prog = coordinator.data.get(mac) if coordinator.data else None
        if prog and prog.program_code:
            initial_settings[mac]["program"] = prog.program_code
            if prog.temp_idx is not None:
                initial_settings[mac]["temp"] = prog.temp_idx
            if prog.spin_idx is not None:
                initial_settings[mac]["spin"] = prog.spin_idx
            if prog.dry_mode_code is not None:
                initial_settings[mac]["dry"] = prog.dry_mode_code

    hass.data.setdefault(DOMAIN, {})
    hass.data[DOMAIN][entry.entry_id] = {
        "client": client,
        "coordinator": coordinator,
        "devices": devices,
        "settings": initial_settings,
    }

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    entry.async_on_unload(entry.add_update_listener(async_reload_entry))
    return True


async def async_reload_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Reload config entry when options are updated."""
    await hass.config_entries.async_reload(entry.entry_id)


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload a config entry."""
    unload_ok = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unload_ok:
        data = hass.data[DOMAIN].pop(entry.entry_id, None)
        if data and "client" in data:
            data["client"].stop_mqtt_listener()
    return unload_ok
