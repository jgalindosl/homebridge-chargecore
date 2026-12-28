<img src="images/chargecore-logo.png" alt="Chargecore" height="50">

# homebridge-chargecore [![verified-by-homebridge](https://img.shields.io/badge/_-verified-blueviolet?color=%23491F59&style=flat&logoColor=%23FFFFFF&logo=homebridge)](https://github.com/homebridge/homebridge/wiki/Verified-Plugins)

A [Homebridge](https://homebridge.io) plugin that runs an [OCPP](https://openchargealliance.org/protocols/open-charge-point-protocol/) 1.6 central system and exposes each ChargeCore EV wall charger as a metered [Matter](https://csa-iot.org/all-solutions/matter/) outlet.

## Supported Devices
The following Chargecore devices have been tested with this plugin
* [AC003+ EV (AC003PT27)](https://www.chargecoreglobal.com/nkr-ac003-single-output-wall-mounted-electric-car-charger_456)

## Charger configuration

<table>
  <tr>
    <td width="55%" valign="top">
      <img src="images/chargecore-url.jpg" alt="Chargecore WebSocket URL configuration" width="100%">
    </td>
    <td width="45%" valign="top">
      <ol>
        <li>Log in through the cog icon (default password: <code>123456</code>)</li>
        <li>Go to <strong>Settings → URL</strong></li>
        <li>Replace the URL with <code>ws://HOME_BRIDGE_HOST:9443/chargecore</code></li>
        <li>Press <strong>OK</strong> and wait for the success message to disappear. Do not press OK again</li>
      </ol>
    </td>
  </tr>
</table>

## Matter setup

Enable **Matter** on the bridge running ChargeCore and pair it with Apple Home using the **Matter pairing code**. ChargeCore is Matter-only. [Homebridge UI 5.28.0 and later](https://github.com/homebridge/homebridge/wiki/Matter-Plugins#declaring-supported-transports) defaults new ChargeCore child bridges to Matter on and HAP off. Check the settings on existing bridges. Leave HAP enabled if other plugins on that bridge need it.

Each charger appears as one **On/Off Outlet**, published as a part of a bridged device. Turn it on to start a charging session and off to stop it. The outlet stays on during a suspended session. A charger that stops sending telemetry becomes unreachable after `offlineAfterSeconds`.

The outlet part publishes both measurement clusters from OCPP `MeterValues`.

- `ElectricalPowerMeasurement` reports live power, voltage and current in mW, mV and mA.
- `ElectricalEnergyMeasurement` reports cumulative imported energy in mWh when it changes, at most once every 30 seconds.

The outlet type allows compatible controllers to show live watts on the same tile. [Apple Home display support](https://github.com/keremerkan/homebridge-shelly-matter#apple-home-behaviours) depends on the OS version and the charger reporting active power.

### Upgrading

ChargeCore removes its cached HAP accessories and replaces Matter EV charger (EVSE) endpoints and earlier flat outlets with the new outlet. It gets a new identifier, so set its room again and check scenes and automations that referenced the old devices. The HAP vehicle contact sensor and EVSE mode controls are gone. Remove `exposeVehicleSensor` from older configurations and use `autoStartOnConnect` to control automatic charging.

## Requirements

- Homebridge 2.5 or later with Matter enabled
- Node.js 22.12.0 or later in the 22.x series, 24.x, or 26.x
- An OCPP 1.6 JSON charger acting as a WebSocket client

## Install and build

```bash
npm install
npm run build
npm link
```

## Configuration

Add the platform through Homebridge UI, or add this to `config.json`:

```json
{
  "platform": "ChargeCore",
  "name": "ChargeCore",
  "host": "0.0.0.0",
  "port": 9443,
  "offlineAfterSeconds": 90,
  "allowedChargerIds": ["garage-wallbox"],
  "logWebSocketTraffic": false,
  "autoStartOnConnect": false
}
```

Set `autoStartOnConnect` to `true` to send `RemoteStartTransaction` as soon as the charger reports a vehicle plugged in (connector status changes to `Preparing`). A session stopped from Home stays stopped until the vehicle is unplugged and reconnected.

Without a `tls` section, the plugin listens using plain `ws://`. The endpoint does not require authentication, so expose its port only on a trusted, isolated network. Use `allowedChargerIds` to reject unexpected identifiers, but do not treat an identifier as a credential. If this value is empty, any device on the network that connects to the server gets an accessory.

To enable `wss://`, add certificate paths that are readable inside the Homebridge container or process:

```json
"tls": {
  "certPath": "/var/lib/homebridge/chargecore/fullchain.pem",
  "keyPath": "/var/lib/homebridge/chargecore/privkey.pem"
}
```

Restart Homebridge after changing TLS files.

For mutual TLS, set `tls.clientCaPath` to a PEM CA file. The plugin will then require a client certificate signed by that CA.

## Docker Compose

The included [`docker-compose.test.yml`](./docker-compose.test.yml) is a minimal override for an existing Homebridge Compose deployment. It only mounts this repository at Homebridge's local plugin path.

```bash
cd /path/to/homebridge-chargecore
npm ci
npm run build
export CHARGECORE_PLUGIN_PATH="$PWD"

# Merge the plugin override with your existing Homebridge Compose definition.
docker compose \
  -f /path/to/existing-homebridge/docker-compose.yml \
  -f /path/to/homebridge-chargecore/docker-compose.test.yml \
  up -d
```

If your existing service is not named `homebridge`, change the service name in the override to match it. The host build supplies `dist/` and `node_modules/`, including the `ws` runtime dependency. If TLS is enabled, certificate paths must already be available inside the container.

## Charger connection

Connect to:

```text
ws://HOME_BRIDGE_HOST:9443/chargecore/CHARGEBOX_ID
```

The WebSocket base path is fixed to `/chargecore` and is not configurable. Configure `ws://HOME_BRIDGE_HOST:9443/chargecore` without a trailing slash; the charger must append its ChargeBox ID. Connections to the base path without an ID are rejected.

Compression is disabled and the default maximum message size is 65,536 bytes. Messages must be UTF-8 JSON text, not binary frames.

## OCPP 1.6 support

The server accepts OCPP 1.6 JSON array frames only. It handles `BootNotification`, `Heartbeat`, `StatusNotification`, `MeterValues`, `Authorize`, `StartTransaction`, `StopTransaction`, `DataTransfer`, `DiagnosticsStatusNotification`, and `FirmwareStatusNotification`.

`StatusNotification` drives availability, vehicle connection, charging state, and faults. `MeterValues` maps `Power.Active.Import`, `Energy.Active.Import.Register`, `Current.Import`, and `Voltage` into the Matter power and energy clusters. Matter on/off requests are sent as OCPP `RemoteStartTransaction` (using the last active connector and the `homebridge` idTag) and `RemoteStopTransaction` calls. Stopping requires a known transaction id, which is captured from `StartTransaction` or recovered from `MeterValues` after a reconnect.

Unsupported charger calls receive an OCPP `NotSupported` CALLERROR.

## Operational notes

- Set `offlineAfterSeconds` to at least three times the telemetry interval.
- Enable `logWebSocketTraffic` for full OCPP connection, message, command, acknowledgement, disconnect, and heartbeat diagnostics. Message payloads may contain sensitive charger data.
- Put charger IDs in `allowedChargerIds` whenever the set of devices is known.
- Keep the WebSocket port on a trusted LAN or firewall it to charger addresses. The endpoint does not require authentication; TLS is optional.
- A newer connection for the same charger ID replaces the older one.
- Accessories are discovered on the first accepted OCPP `BootNotification` and retained by Homebridge across restarts.

## Development

```bash
npm test
npm run lint
npm run build
```
