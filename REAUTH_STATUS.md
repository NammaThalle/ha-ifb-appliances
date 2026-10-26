# IFB Washer Cloud – Re-authentication & Auto-Refresh Resolution

> **Branch**: `feature/reauth-flow`  
> **Last updated**: Dec 17, 2026  
> **Status**: ✅ Resolved (OAuth 1.0a REST + OAuth 2.0 PKCE + Auto-Refreshing `refresh_token`)

---

## Root Cause Found
1. `ifbappliances.com` migrated its frontend to Adobe AEM (returning `HTTP 404` on `/rest/V1/*`), while Adobe Edge Graph (`edge-graph.adobe.io`) `verifyAppOtp` hangs for ~60s and returns `408`/`503` (or `"Unable to unserialize value"` without PKCE).
2. Reverse-proxying the official **MyIFB** iOS app (`MyIFB/2`) revealed the active production authentication flow:
   - The app connects directly to **`mcprod.ifbappliances.com`** (`prod.magentocloud.map.fastly.net`) using OAuth 1.0a `HMAC-SHA256` REST endpoints (`restapi/login` and `restapi/otpverify`).
   - Passing `"base_version": "2"` with PKCE (`code_challenge`, `code_challenge_method: "S256"`) returns an OAuth2 authorization code and `client_id` (`aK9uNoA8QS`) in `cloud_data.data`.
   - Exchanging that code at `POST https://myifb.ifbcloud.in/api/v5/auth/token` (`grant_type: "authorization_code"`) yields both a 28-day IoT `access_token` **and** a rotating `refresh_token`.
   - Calling `POST https://myifb.ifbcloud.in/api/v5/auth/token` (`grant_type: "refresh_token"`) silently refreshes expired access tokens without user OTP intervention.

---

## Implemented Changes
1. **OAuth 1.0a + PKCE Auth in `IfbCloudClient`** (`ifb_cloud/client.py` & `custom_components/ifb_washer_cloud/ifb_cloud/client.py`):
   - `request_otp()` calls `mcprod.ifbappliances.com/rest/V1/restapi/login` with OAuth 1.0a HMAC-SHA256 signature.
   - `verify_otp()` generates a PKCE `S256` verifier/challenge, verifies via `mcprod.ifbappliances.com/rest/V1/restapi/otpverify` (`base_version: "2"`), and exchanges the returned code at `myifb.ifbcloud.in/api/v5/auth/token`.
   - `refresh_access_token()` acquires an `asyncio.Lock` (to protect rotating refresh tokens), refreshes via `grant_type: "refresh_token"`, and invokes `token_update_callback` to persist new credentials.
   - `_post_api()` and `send_command()` automatically refresh and retry once on `401`/`403` or MQTT authorization failure before raising `IfbAuthError`.
2. **Home Assistant Persistence** (`__init__.py`, `config_flow.py`, `const.py`):
   - Stores `refresh_token` and `oauth_client_id` in `ConfigEntry.data`.
   - Registers `token_update_callback` in `async_setup_entry` so rotated tokens are persisted seamlessly across HA restarts.
3. **Unit Tests** (`tests/test_client.py`):
   - Added unit tests for OAuth1 `request_otp`, PKCE `verify_otp` token exchange, and automatic 401 refresh + callback persistence (`43` tests passing).
