"""Config flow for IFB Washer Cloud integration."""

from __future__ import annotations

import logging
import re
from typing import Any, Dict, Mapping, Optional

import voluptuous as vol
from homeassistant import config_entries
from homeassistant.helpers.aiohttp_client import async_get_clientsession

from .const import (
    AUTH_TYPE_CREDENTIALS,
    AUTH_TYPE_OTP,
    AUTH_TYPE_TOKEN,
    CONF_AUTH_TYPE,
    CONF_CALLING_CODE,
    CONF_DEVICE_NAME,
    CONF_MAC,
    CONF_MQTT_CLIENT_ID,
    CONF_OAUTH_CLIENT_ID,
    CONF_OTP,
    CONF_PASSWORD,
    CONF_PHONE,
    CONF_REFRESH_TOKEN,
    CONF_TOKEN,
    CONF_USER_ID,
    CONF_MQTT_BACKOFF,
    CONF_SCAN_INTERVAL_RUNNING,
    CONF_SCAN_INTERVAL_IDLE,
    DEFAULT_CALLING_CODE,
    DEFAULT_MQTT_BACKOFF,
    DEFAULT_SCAN_INTERVAL_RUNNING,
    DEFAULT_SCAN_INTERVAL_IDLE,
    DOMAIN,
)

try:
    from .ifb_cloud.client import IfbAuthError, IfbCloudClient, IfbConnectionError
except ImportError:
    from ifb_cloud.client import IfbAuthError, IfbCloudClient, IfbConnectionError

_LOGGER = logging.getLogger(__name__)

MAC_REGEX = re.compile(r"^([0-9A-Fa-f]{2}[:-]){5}([0-9A-Fa-f]{2})$")


class IfbWasherCloudConfigFlow(config_entries.ConfigFlow, domain=DOMAIN):
    """Handle a config flow for IFB Washer Cloud."""

    VERSION = 1

    def __init__(self) -> None:
        """Initialize flow state."""
        self._phone: str = ""
        self._calling_code: str = DEFAULT_CALLING_CODE
        self._client: Optional[IfbCloudClient] = None
        self._reauth_entry: Optional[config_entries.ConfigEntry] = None

    @staticmethod
    def async_get_options_flow(config_entry: config_entries.ConfigEntry) -> config_entries.OptionsFlow:
        """Get the options flow handler."""
        return IfbWasherOptionsFlow(config_entry)

    async def async_step_user(self, user_input: Optional[Dict[str, Any]] = None) -> config_entries.ConfigFlowResult:
        """Handle initial step where user selects auth method or enters credentials."""
        errors: Dict[str, str] = {}

        if user_input is not None:
            session = async_get_clientsession(self.hass)
            auth_type = user_input.get(CONF_AUTH_TYPE, AUTH_TYPE_OTP)

            try:
                if auth_type == AUTH_TYPE_OTP:
                    raw_phone = str(user_input.get(CONF_PHONE) or "").strip()
                    clean_phone = re.sub(r"\D", "", raw_phone)
                    if clean_phone.startswith("91") and len(clean_phone) > 10:
                        clean_phone = clean_phone[2:]

                    if not clean_phone:
                        errors[CONF_PHONE] = "phone_required"
                    elif len(clean_phone) != 10:
                        errors[CONF_PHONE] = "phone_format"
                    else:
                        calling_code = user_input.get(CONF_CALLING_CODE, DEFAULT_CALLING_CODE)
                        self._phone = clean_phone
                        self._calling_code = calling_code
                        self._client = IfbCloudClient(session=session)

                        await self._client.request_otp(phone=clean_phone, calling_code=calling_code)
                        return await self.async_step_otp()

                elif auth_type == AUTH_TYPE_TOKEN:
                    token = user_input.get(CONF_TOKEN, "").strip()
                    user_id = user_input.get(CONF_USER_ID)
                    if not token:
                        errors[CONF_TOKEN] = "invalid_auth"
                    else:
                        client = IfbCloudClient(token=token, user_id=user_id, session=session)
                        self._client = client
                        devices = await client.get_all_devices()
                        if not devices:
                            return await self.async_step_manual_mac()
                        else:
                            await self.async_set_unique_id(f"ifb_cloud_{user_id or devices[0].mac}")
                            self._abort_if_unique_id_configured()
                            return self.async_create_entry(
                                title=f"IFB Cloud ({len(devices)} appliance{'s' if len(devices) > 1 else ''})",
                                data=user_input,
                            )

                else:
                    raw_phone = str(user_input.get(CONF_PHONE) or "").strip()
                    password = str(user_input.get(CONF_PASSWORD) or "")
                    calling_code = user_input.get(CONF_CALLING_CODE, DEFAULT_CALLING_CODE)

                    if not password:
                        errors[CONF_PASSWORD] = "invalid_auth"
                    else:
                        client = IfbCloudClient(session=session)
                        self._client = client
                        await client.login_with_password(
                            phone_or_email=raw_phone,
                            password=password,
                            calling_code=calling_code,
                        )
                        devices = await client.get_all_devices()
                        user_input[CONF_TOKEN] = client.token
                        user_input[CONF_USER_ID] = client.user_id

                        if not devices:
                            return await self.async_step_manual_mac()
                        else:
                            await self.async_set_unique_id(f"ifb_cloud_{client.user_id or raw_phone}")
                            self._abort_if_unique_id_configured()
                            return self.async_create_entry(
                                title=f"IFB Cloud ({raw_phone})",
                                data=user_input,
                            )

            except IfbAuthError as err:
                _LOGGER.warning("IFB auth error: %s", err)
                errors["base"] = "invalid_auth"
            except IfbConnectionError:
                errors["base"] = "cannot_connect"
            except Exception as err:
                _LOGGER.exception("Unexpected error in IFB Cloud setup: %s", err)
                errors["base"] = "unknown"

        schema = vol.Schema(
            {
                vol.Required(CONF_AUTH_TYPE, default=AUTH_TYPE_OTP): vol.In(
                    {
                        AUTH_TYPE_OTP: "Mobile Number (SMS OTP Verification)",
                        AUTH_TYPE_CREDENTIALS: "Mobile Number / Email & Password",
                        AUTH_TYPE_TOKEN: "Direct Bearer Auth Token",
                    }
                ),
                vol.Required(CONF_PHONE): str,
                vol.Optional(CONF_CALLING_CODE, default=DEFAULT_CALLING_CODE): str,
                vol.Optional(CONF_PASSWORD): str,
                vol.Optional(CONF_TOKEN): str,
                vol.Optional(CONF_USER_ID): str,
            }
        )

        return self.async_show_form(step_id="user", data_schema=schema, errors=errors)

    async def async_step_otp(self, user_input: Optional[Dict[str, Any]] = None) -> config_entries.ConfigFlowResult:
        """Handle OTP verification step."""
        errors: Dict[str, str] = {}

        if user_input is not None:
            raw_otp = str(user_input.get(CONF_OTP) or "").strip()
            clean_otp = re.sub(r"\D", "", raw_otp)
            if len(clean_otp) not in (4, 6):
                errors["base"] = "invalid_otp"
            else:
                session = async_get_clientsession(self.hass)
                if self._client is None:
                    self._client = IfbCloudClient(session=session)

                target_phone = self._phone or (self._reauth_entry.data.get(CONF_PHONE) if self._reauth_entry else "")
                target_calling_code = self._calling_code or (self._reauth_entry.data.get(CONF_CALLING_CODE) if self._reauth_entry else DEFAULT_CALLING_CODE)
                _LOGGER.debug("[IFB ConfigFlow] Verifying OTP for phone '%s'", target_phone)

                try:
                    await self._client.verify_otp(
                        phone=target_phone,
                        otp=clean_otp,
                        calling_code=target_calling_code,
                    )
                    if self._reauth_entry is not None:
                        effective_token = self._client.cloud_token or self._client.token
                        _LOGGER.debug("[IFB ConfigFlow] Reauth successful; updating config entry with new token")
                        return self.async_update_reload_and_abort(
                            self._reauth_entry,
                            data={
                                **self._reauth_entry.data,
                                CONF_AUTH_TYPE: AUTH_TYPE_OTP,
                                CONF_PHONE: target_phone,
                                CONF_CALLING_CODE: target_calling_code,
                                CONF_TOKEN: effective_token,
                                "cloud_token": self._client.cloud_token,
                                CONF_REFRESH_TOKEN: self._client.refresh_token,
                                CONF_OAUTH_CLIENT_ID: self._client.oauth_client_id,
                                CONF_USER_ID: self._client.user_id or self._reauth_entry.data.get(CONF_USER_ID),
                            },
                        )

                    devices = await self._client.get_all_devices()
                    if not devices:
                        return await self.async_step_manual_mac()
                    else:
                        await self.async_set_unique_id(f"ifb_cloud_{self._client.user_id or target_phone}")
                        self._abort_if_unique_id_configured()

                        effective_token = self._client.cloud_token or self._client.token
                        return self.async_create_entry(
                            title=f"IFB Cloud ({target_phone})",
                            data={
                                CONF_AUTH_TYPE: AUTH_TYPE_OTP,
                                CONF_PHONE: target_phone,
                                CONF_CALLING_CODE: target_calling_code,
                                CONF_TOKEN: effective_token,
                                "cloud_token": self._client.cloud_token,
                                CONF_REFRESH_TOKEN: self._client.refresh_token,
                                CONF_OAUTH_CLIENT_ID: self._client.oauth_client_id,
                                CONF_USER_ID: self._client.user_id,
                            },
                        )
                except IfbAuthError as err:
                    _LOGGER.error("IFB OTP verification auth error: %s", err)
                    errors["base"] = "invalid_otp"
                except IfbConnectionError as err:
                    _LOGGER.error("IFB OTP verification connection error: %s", err)
                    errors["base"] = "cannot_connect"
                except Exception as err:
                    _LOGGER.exception("Unexpected error verifying OTP: %s", err)
                    errors["base"] = "unknown"

        schema = vol.Schema(
            {
                vol.Required(CONF_OTP): str,
            }
        )

        return self.async_show_form(
            step_id="otp",
            data_schema=schema,
            errors=errors,
            description_placeholders={"phone": self._phone},
        )

    async def async_step_manual_mac(
        self, user_input: Optional[Dict[str, Any]] = None
    ) -> config_entries.ConfigFlowResult:
        """Prompt user for appliance MAC if not discovered via cloud catalog."""
        errors: Dict[str, str] = {}

        if user_input is not None:
            mac_str = str(user_input.get(CONF_MAC) or "").strip()
            if not MAC_REGEX.match(mac_str):
                errors[CONF_MAC] = "invalid_mac"
            else:
                user_id = self._client.user_id if self._client else self._phone
                token = self._client.token if self._client else ""
                clean_mac = mac_str.lower()
                dev_name = str(user_input.get(CONF_DEVICE_NAME) or "IFB Washer Dryer").strip()

                await self.async_set_unique_id(f"ifb_cloud_{user_id or clean_mac}")
                self._abort_if_unique_id_configured()

                return self.async_create_entry(
                    title=f"IFB Cloud ({dev_name})",
                    data={
                        CONF_AUTH_TYPE: AUTH_TYPE_OTP,
                        CONF_PHONE: self._phone,
                        CONF_CALLING_CODE: self._calling_code,
                        CONF_TOKEN: token,
                        "cloud_token": self._client.cloud_token if self._client else None,
                        CONF_REFRESH_TOKEN: self._client.refresh_token if self._client else None,
                        CONF_OAUTH_CLIENT_ID: self._client.oauth_client_id if self._client else None,
                        CONF_USER_ID: user_id,
                        CONF_MAC: clean_mac,
                        CONF_DEVICE_NAME: dev_name,
                    },
                )

        schema = vol.Schema(
            {
                vol.Required(CONF_MAC): str,
                vol.Optional(CONF_DEVICE_NAME, default="IFB Washer Dryer"): str,
            }
        )

        return self.async_show_form(
            step_id="manual_mac",
            data_schema=schema,
            errors=errors,
        )

    async def async_step_reconfigure(
        self, user_input: Optional[Dict[str, Any]] = None
    ) -> config_entries.ConfigFlowResult:
        """Handle reconfiguration step."""
        _LOGGER.debug("[IFB ConfigFlow] async_step_reconfigure triggered")
        self._reauth_entry = self.hass.config_entries.async_get_entry(self.context["entry_id"])
        if self._reauth_entry is not None:
            self._phone = str(self._reauth_entry.data.get(CONF_PHONE) or "")
            self._calling_code = str(self._reauth_entry.data.get(CONF_CALLING_CODE) or DEFAULT_CALLING_CODE)
        return await self.async_step_reauth_confirm(user_input)

    async def async_step_reauth(
        self, entry_data: Mapping[str, Any]
    ) -> config_entries.ConfigFlowResult:
        """Handle reauthentication when the cloud session token expires."""
        _LOGGER.debug("[IFB ConfigFlow] async_step_reauth triggered with entry: %s", self.context.get("entry_id"))
        self._reauth_entry = self.hass.config_entries.async_get_entry(self.context["entry_id"])
        self._phone = str(entry_data.get(CONF_PHONE) or (self._reauth_entry.data.get(CONF_PHONE) if self._reauth_entry else "") or "")
        self._calling_code = str(entry_data.get(CONF_CALLING_CODE) or (self._reauth_entry.data.get(CONF_CALLING_CODE) if self._reauth_entry else "") or DEFAULT_CALLING_CODE)
        return await self.async_step_reauth_confirm()

    async def async_step_reauth_confirm(
        self, user_input: Optional[Dict[str, Any]] = None
    ) -> config_entries.ConfigFlowResult:
        """Confirm reauthentication method and request OTP or validate credentials."""
        _LOGGER.debug("[IFB ConfigFlow] async_step_reauth_confirm called")
        errors: Dict[str, str] = {}

        if user_input is not None:
            session = async_get_clientsession(self.hass)
            auth_type = user_input.get(CONF_AUTH_TYPE, AUTH_TYPE_OTP)
            try:
                if auth_type == AUTH_TYPE_OTP:
                    raw_phone = str(user_input.get(CONF_PHONE) or self._phone).strip()
                    clean_phone = re.sub(r"\D", "", raw_phone)
                    if clean_phone.startswith("91") and len(clean_phone) > 10:
                        clean_phone = clean_phone[2:]
                    if not clean_phone or len(clean_phone) != 10:
                        errors[CONF_PHONE] = "phone_format"
                    else:
                        calling_code = user_input.get(CONF_CALLING_CODE, self._calling_code)
                        self._phone = clean_phone
                        self._calling_code = calling_code
                        self._client = IfbCloudClient(session=session)
                        _LOGGER.debug("[IFB ConfigFlow] Requesting OTP for %s via sendAppOtp", clean_phone)
                        await self._client.request_otp(phone=clean_phone, calling_code=calling_code)
                        _LOGGER.debug("[IFB ConfigFlow] OTP successfully requested via sendAppOtp for %s", clean_phone)
                        return await self.async_step_otp()

                elif auth_type == AUTH_TYPE_TOKEN:
                    token = str(user_input.get(CONF_TOKEN) or "").strip()
                    if not token:
                        errors[CONF_TOKEN] = "invalid_auth"
                    elif self._reauth_entry is not None:
                        user_id = str(user_input.get(CONF_USER_ID) or self._reauth_entry.data.get(CONF_USER_ID) or "")
                        client = IfbCloudClient(token=token, user_id=user_id, session=session)
                        await client.get_all_devices()
                        return self.async_update_reload_and_abort(
                            self._reauth_entry,
                            data={
                                **self._reauth_entry.data,
                                CONF_AUTH_TYPE: AUTH_TYPE_TOKEN,
                                CONF_TOKEN: token,
                                CONF_USER_ID: user_id,
                            },
                        )

                else:
                    raw_phone = str(user_input.get(CONF_PHONE) or self._phone).strip()
                    password = str(user_input.get(CONF_PASSWORD) or "")
                    calling_code = user_input.get(CONF_CALLING_CODE, self._calling_code)
                    if not password:
                        errors[CONF_PASSWORD] = "invalid_auth"
                    elif self._reauth_entry is not None:
                        client = IfbCloudClient(session=session)
                        await client.login_with_password(
                            phone_or_email=raw_phone,
                            password=password,
                            calling_code=calling_code,
                        )
                        return self.async_update_reload_and_abort(
                            self._reauth_entry,
                            data={
                                **self._reauth_entry.data,
                                CONF_AUTH_TYPE: AUTH_TYPE_CREDENTIALS,
                                CONF_PHONE: raw_phone,
                                CONF_CALLING_CODE: calling_code,
                                CONF_PASSWORD: password,
                                CONF_TOKEN: client.token,
                                CONF_USER_ID: client.user_id or self._reauth_entry.data.get(CONF_USER_ID),
                            },
                        )
            except IfbAuthError as err:
                _LOGGER.warning("[IFB ConfigFlow] IFB auth error during reauth: %s", err)
                errors["base"] = "invalid_auth"
            except IfbConnectionError as err:
                _LOGGER.warning("[IFB ConfigFlow] IFB connection error during reauth: %s", err)
                errors["base"] = "cannot_connect"
            except Exception as err:
                _LOGGER.exception("[IFB ConfigFlow] Unexpected error during IFB reauthentication: %s", err)
                errors["base"] = "unknown"

        schema = vol.Schema(
            {
                vol.Required(CONF_AUTH_TYPE, default=AUTH_TYPE_OTP): vol.In(
                    {
                        AUTH_TYPE_OTP: "Mobile Number (SMS OTP Verification)",
                        AUTH_TYPE_CREDENTIALS: "Mobile Number / Email & Password",
                        AUTH_TYPE_TOKEN: "Direct Bearer Auth Token",
                    }
                ),
                vol.Optional(CONF_PHONE, default=self._phone): str,
                vol.Optional(CONF_CALLING_CODE, default=self._calling_code): str,
                vol.Optional(CONF_PASSWORD): str,
                vol.Optional(CONF_TOKEN): str,
            }
        )

        return self.async_show_form(
            step_id="reauth_confirm",
            data_schema=schema,
            errors=errors,
            description_placeholders={"phone": self._phone},
        )


class IfbWasherOptionsFlow(config_entries.OptionsFlow):
    """Handle options for IFB Washer Cloud."""

    def __init__(self, config_entry: config_entries.ConfigEntry) -> None:
        """Initialize options flow."""
        self._config_entry = config_entry

    async def async_step_init(self, user_input: Optional[Dict[str, Any]] = None) -> config_entries.ConfigFlowResult:
        """Manage integration options."""
        errors: Dict[str, str] = {}
        current_mac = self._config_entry.options.get(CONF_MAC) or self._config_entry.data.get(CONF_MAC, "")
        current_name = self._config_entry.options.get(CONF_DEVICE_NAME) or self._config_entry.data.get(
            CONF_DEVICE_NAME, "IFB Washer Dryer"
        )
        current_mqtt_client_id = self._config_entry.options.get(CONF_MQTT_CLIENT_ID) or self._config_entry.data.get(
            CONF_MQTT_CLIENT_ID, ""
        )
        current_backoff = self._config_entry.options.get(
            CONF_MQTT_BACKOFF, DEFAULT_MQTT_BACKOFF
        )
        current_scan_running = self._config_entry.options.get(
            CONF_SCAN_INTERVAL_RUNNING, DEFAULT_SCAN_INTERVAL_RUNNING
        )
        current_scan_idle = self._config_entry.options.get(
            CONF_SCAN_INTERVAL_IDLE, DEFAULT_SCAN_INTERVAL_IDLE
        )

        if user_input is not None:
            mac_str = str(user_input.get(CONF_MAC) or "").strip()
            if mac_str and not MAC_REGEX.match(mac_str):
                errors[CONF_MAC] = "invalid_mac"
            else:
                return self.async_create_entry(title="", data=user_input)

        schema = vol.Schema(
            {
                vol.Optional(CONF_MAC, default=current_mac): str,
                vol.Optional(CONF_DEVICE_NAME, default=current_name): str,
                vol.Optional(CONF_MQTT_CLIENT_ID, default=current_mqtt_client_id): str,
                vol.Optional(CONF_MQTT_BACKOFF, default=current_backoff): vol.All(
                    vol.Coerce(int), vol.Range(min=30, max=600)
                ),
                vol.Optional(CONF_SCAN_INTERVAL_RUNNING, default=current_scan_running): vol.All(
                    vol.Coerce(int), vol.Range(min=2, max=60)
                ),
                vol.Optional(CONF_SCAN_INTERVAL_IDLE, default=current_scan_idle): vol.All(
                    vol.Coerce(int), vol.Range(min=5, max=300)
                ),
            }
        )

        return self.async_show_form(step_id="init", data_schema=schema, errors=errors)
