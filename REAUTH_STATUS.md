# IFB Washer Cloud – Re-authentication Investigation Status

> **Branch**: `feature/reauth-flow`  
> **Last updated**: Nov 2026  
> **Status**: 🔴 Blocked on upstream IFB IoT Cloud server-side `verifyAppOtp` timeout

---

## What Was Done

### 1. Re-auth Flow Implemented (HA Integration)
- `async_step_reauth` / `async_step_reauth_confirm` / `async_step_reconfigure` added to `config_flow.py`.
- `ConfigEntryAuthFailed` raised in `coordinator.py` and `__init__.py` on `HTTP 401` from `myifb.ifbcloud.in`.
- `cloud_token` property added to `IfbCloudClient`; reauth config-entry update preserves `cloud_token` and `user_id`.
- Reauth strings added to `strings.json` and `translations/en.json`.
- 40 unit tests all pass.

### 2. GraphQL Schema Bugs Fixed in `client.py`
| Bug | Fix |
|-----|-----|
| `sendAppOtp` used wrong inline variable types | Changed to `mutation SendAppOtp($input: sendAppOtpInput!)` |
| `verifyAppOtp` used f-string interpolation | Changed to `mutation VerifyAppOtp($input: AppVerifyOtpInput!)` with variables |
| `cloudData` queried with sub-fields (it's a `String` scalar) | Removed sub-field selection; `cloudData` is JSON-encoded string |
| `'NoneType'.get()` crash when `verifyAppOtp` returns null | Guarded with `(app_data.get("data") or {})` everywhere |
| `verifyAppOtp` timeout too short | Increased to `120s` |

### 3. Endpoint Research Summary
| Endpoint | Result |
|----------|--------|
| `verifyOtpAndLogin` (4-digit OTP, Magento) | ✅ Works – returns Magento JWT (valid ~1 year) |
| `myifb.ifbcloud.in/api/v5/*` with Magento JWT | ❌ `HTTP 401` – Magento tokens rejected by IoT server |
| `customer { cloudData }` GraphQL with Magento JWT | ❌ Returns `null` |
| `sendAppOtp` (6-digit, Adobe Edge Graph) | ✅ Works – OTP delivered to phone reliably |
| `verifyAppOtp` with valid 6-digit OTP | ❌ `HTTP 408 Request Timeout` from IFB server **every time** |
| `verifyAppOtp` with invalid OTP | ✅ Returns `Invalid OTP` in `0.47s` (confirms client-side is correct) |
| `ifbappliances.com/rest/V1/restapi/otpverify` (OAuth 1.0a) | ❌ `HTTP 404` – endpoint removed (AEM migration) |
| `myifb.ifbcloud.in/api/v5/auth/token` | ❌ `401 Invalid client credentials` – needs `client_id` not in APK |

### 4. Root Cause Confirmed
IFB's Adobe Edge Graph backend (`verifyAppOtp` resolver) **hangs on the IoT Cloud provisioning step** (`cloudData`) for valid OTPs, returning `HTTP 408` after 60s. Invalid OTPs fail fast locally. This is a **server-side bug at IFB** – not a client/integration issue. The official MyIFB iOS app still works because it has a **cached IoT JWT** from before this regression started.

---

## Current Live State on Portress (`10.0.50.9`)
- `homeassistant` Docker container running with this integration.
- `cloud_token: null` in `core.config_entries` (expired Nov 10, 2026).
- `token`: fresh Magento JWT (valid until ~Sep 2027) – useless for MQTT.
- MQTT: `Not authorized (rc=5)` on `mqttesp.ifbcloud.in:8887` – IoT JWT needed.

---

## Next Steps to Unblock (Priority Order)

### Option A: `verifyAppEmailPhoneOtp` (Try First – 10 min)
Adobe Edge Graph exposes two related mutations that may avoid the hung backend:
```graphql
mutation SendAppEmailPhoneOtp($input: emailPhone!) {
  sendAppEmailPhoneOtp(input: $input) { status message }
}
# input: { phone: "7875671849" }
```
Then verify with:
```graphql
mutation VerifyAppEmailPhoneOtp($input: verifyOtpEmailPhone!) {
  verifyAppEmailPhoneOtp(input: $input) {
    status message
    customer { cloudData }
  }
}
# input: { phone: "7875671849", otp: "<OTP>", baseVersion: "2.0.29",
#          codeChallenge: "<S256>", codeChallengeMethod: "S256" }
```
`customer.cloudData` on this path may return the IoT token without hitting the broken provisioner.

### Option B: Capture `MyIFB/2.0.29` (iOS) via mitmproxy (Best Long-term Fix)
Portress (`10.0.50.9`) already has mitmproxy set up at `~/mitmproxy/` with CA installed on iPhone.
1. Set iPhone Wi-Fi HTTP proxy → `10.0.50.9:8080`
2. Start mitmproxy: `mitmdump -w /home/nammathalle/mitmproxy/traffic_new.log --mode regular`
3. Open MyIFB app → go to Profile → force logout → re-login
4. The mitmproxy log will capture the exact GraphQL or `/api/v5/auth/token` request with the iOS `client_id` / refresh token that the new app uses
5. Implement the same flow in `IfbCloudClient.verify_otp()` or add a `refresh_token()` method

### Option C: Extract Token from MQTT Bridge (Fastest If App Is Active)
Phase 5 of `analysis/PROTOCOL_REVERSE_ENGINEERING.md` documented the working MQTT bridge setup.  
If the user opens the MyIFB app while the bridge is running on Portress port 8887 with hairpin NAT active, the MQTT `CONNECT` packet's `Password` field will contain the live IoT JWT.  
See `analysis/PROTOCOL_REVERSE_ENGINEERING.md § Phase 5` for the full setup procedure.

---

## Key Constants & Credentials
```python
# From BuildConfig.java (Android APK)
CONSUMER_KEY = "dn91hvp2qsh8ycykh0vnpua9hql6aodl"
CONSUMER_SEC = "8tj6e0hpez1dzcybotwkqv6fhjg15q8t"
TOKEN_KEY    = "p4a1az6icd72iyxxhdm9mianlgmhmwxs"
TOKEN_SEC    = "7bm1n2rf9l6uco3kk3jc3kxsfxwg013k"

# User account
PHONE        = "7875671849"
CALLING_CODE = "+91"
USER_ID      = "7875671849"  # IoT cloud user ID (confirmed from earlier working session)

# Device
MAC          = "48:9d:31:ce:3b:f2"
SERIAL       = "0337352609070054Y2"
MQTT_CLIENT  = "c9898b8eb40c76a7"  # Authorized controller client ID (captured via MQTT bridge)

# GraphQL endpoint
GRAPHQL_URL  = "https://edge-graph.adobe.io/api/c966e57b-84c0-4ebb-898a-6e860cf1f906/graphql"

# IoT MQTT broker
MQTT_HOST    = "mqttesp.ifbcloud.in"
MQTT_PORT    = 8887
```

## Scratch Scripts
Exploratory test scripts are in `analysis/scratch/` (gitignored):
- `test_oauth1_otpverify.py` – tests OAuth 1.0a signed REST endpoints and v5 auth routes
