<p align="center">
  <img src="admin/homeconnect-local.svg" alt="Home Connect Local" width="140" />
</p>

# ioBroker HomeConnect Local Adapter

Local LAN adapter for Bosch, Siemens and other BSH Home Connect appliances.

The adapter talks to Home Connect appliances directly in the local network instead of using the Home Connect cloud API during runtime. It uses local appliance profiles containing the device key, feature mapping and device description.

> **Project status:** usable for local monitoring and supported local control. Version 0.1.0 is a pre-1.0 development release; device-specific compatibility and the object schema may still evolve.

## Current project status

Implemented now:

- Local AES WebSocket transport: `ws://<ip>:80/homeconnect`.
- Experimental local TLS-PSK WebSocket transport: `wss://<ip>:443/homeconnect`.
- Home Connect local handshake including `/ei/initialValues`, `/ci/services`, optional authentication/info requests and RO reads.
- Profile folder scan for profile ZIP files and extracted profiles.
- Recursive profile loading and de-duplication by `haId`.
- Automatic device suggestions in the adapter config from scanned profiles.
- Optional mDNS discovery through `_homeconnect._tcp.local`.
- Optional automatic host/IP updates from safe mDNS matches.
- Optional automatic enable/add of safely matched discovered appliances when a matching profile ZIP exists.
- Device table with metadata such as type, brand, VIB, MAC, connection type and profile file.
- Cloud-adapter-like online indicator via `<device>.general.connected`.
- Dynamic state creation from `FeatureMapping.xml` and live `/ro/*` values.
- Enum translation from the downloaded device descriptions plus selected German companion states.
- Diagnostic states for appliance info, network info and registered apps/devices.
- Program list states under `availablePrograms.availableList` and `availablePrograms.availableJson`.
- Cloud-compatible root program states:
  - `program.RootSelectedProgram`
  - `program.RootActiveProgram`
- Basic write support through `/ro/values` using `POST`.
- Writable `settings.PowerState` where supported by the appliance.
- Dynamic writable settings/options/program states when the appliance reports `READWRITE`.
- `commands.StartProgram` and `commands.StartProgramWithOptions` for selected-program starts.
- Filtering of dangerous commands such as factory reset, network reset, Wi-Fi deactivation and software update/download commands.
- Offline handling for appliances that are only reachable when switched on, such as washer and dryer.
- Optional, conservative appliance power reset after repeated communication failures and a continuously low external wattage reading.

Known limitations:

- Still experimental and not published as a stable ioBroker adapter package.
- TLS-PSK compatibility depends on the Node/OpenSSL environment and still needs more real-device testing.
- Write/control support is intentionally conservative and should be tested carefully per appliance type.
- The state schema is still evolving; deleting and recreating the device object tree may be useful after updates.

## Profile ZIP files

The adapter needs local Home Connect appliance profiles. These profiles include the PSK/key material and the XML files needed to map UIDs to readable feature names.

Use the Home Connect profile downloader project to create those files:

- https://github.com/bruestel/homeconnect-profile-downloader

Recommended profile directory inside the ioBroker runtime/container:

```bash
/opt/iobroker/iobroker-data/files/0_userdata.0/
```

Place the HomeConnect Local HASS ZIP files there. In ioBroker this is the `0_userdata.0` file area. The adapter scans ZIP files and extracted profile folders recursively.

A single ZIP file or a dedicated subfolder is still supported, but the `0_userdata.0` path is the most convenient default for normal ioBroker installations.

After uploading or replacing profile ZIP files, restart the adapter instance or trigger a scan so the profiles are loaded again.

## Installation from GitHub

In the ioBroker admin UI use a custom GitHub installation from:

```text
dosordie/ioBroker.homeconnect-local
```

CLI alternative:

```bash
iobroker url dosordie/ioBroker.homeconnect-local --host iobroker --debug
iobroker upload homeconnect-local
iobroker restart homeconnect-local.0
```

## Configuration

Recommended workflow with mDNS:

1. Generate/download profile ZIP files with `homeconnect-profile-downloader`.
2. Copy the ZIP files into the configured profile folder, normally `/opt/iobroker/iobroker-data/files/0_userdata.0/`.
3. Enable `enableMdnsDiscovery`.
4. Optionally enable `autoUpdateDiscoveredHosts` so existing configured devices receive the detected IP address.
5. Optionally enable `autoAddDiscoveredDevices` so safely matched devices are automatically enabled or added to the device table.
6. Save and restart the adapter.

Manual workflow without mDNS:

1. Generate/download profile ZIP files with `homeconnect-profile-downloader`.
2. Copy the ZIP files into the configured profile folder.
3. Start the adapter once.
4. The adapter adds scanned profiles to the device table as disabled suggestions.
5. Enter the appliance IP/hostname.
6. Enable the appliance row.
7. Save and restart the adapter.

Important config fields:

- `profilePath`: folder containing profile ZIPs or extracted profiles.
- `autoAddProfiles`: automatically add scanned profiles to the device table as disabled suggestions.
- `enableMdnsDiscovery`: scan the local network for Home Connect appliances via mDNS.
- `autoUpdateDiscoveredHosts`: update existing configured device hosts/IPs from safe mDNS matches.
- `autoAddDiscoveredDevices`: enable or add safely matched discovered devices when a matching profile exists.
- `host`: appliance IP address or hostname.
- `enabled`: enables the appliance connection.
- `debugRaw`: logs received raw `/ro` values for debugging. Disable after testing if personal device/app names are visible.
- `enableRawStates`: creates optional debug states under `raw.uid_<uid>` with raw Home Connect values. Defaults to `false`.

### Staged Wi-Fi reconnect and conservative power reset

Recovery is configured separately for each appliance in the device table and both stages are disabled by default. Configure the first stage:

- `Wi-Fi reconnect`: explicitly enables the first recovery stage.
- `<device>.recovery.wifiReconnectRequested`: output object created by the adapter and intended to be observed by Node-RED. By default the adapter pulses it to boolean `true` for ten seconds, so polling automations can reliably observe it; no external output ID has to be configured.
- `Wi-Fi wait minutes`: time allowed for communication to recover after the trigger (default 2 minutes, hard minimum 1 minute).
- `Output MAC instead of True`: optionally changes the recovery output to a string and emits the appliance MAC address instead of `true`, then clears it to an empty string. The MAC comes from the configured device/profile metadata; if none is available, the Wi-Fi trigger is safely blocked.

The Wi-Fi trigger requires repeated communication failures, but intentionally does not require low power: the appliance may be running while only its Wi-Fi connection is stuck. It is emitted only once in a failure episode. A valid subsequent `/ro/*` message counts as recovery and re-arms both recovery stages. When only Wi-Fi recovery is enabled, an adapter restart also starts a fresh failure episode, so an appliance that was already offline can produce a new pulse after the configured number of failures.

The optional second stage is intended for a switchable external power supply and an independently measured power value. It requires the Wi-Fi stage to be enabled. Configure:

- `Power reset`: explicitly enables the function.
- `<device>.recovery.powerMeasurementWatts`: writable number state created by the adapter. Supply the current consumption in watts from Node-RED.
- `<device>.recovery.powerSwitchStateId`: read-only boolean output created by the adapter and intended to be observed by Node-RED. It is initialized to `true`; the adapter writes `false` to request that power be cut and, after 10 seconds, `true` to request that power be restored. No external output ID has to be configured.
- `<device>.recovery.powerSwitchFeedback`: writable boolean state created by the adapter. Supply the actor's real switching status from Node-RED. It must explicitly be `true`; `false`, a missing value, or a non-boolean value blocks the reset even if the command output says otherwise.
- `Idle threshold (W)`: consumption must be below this value for the appliance to count as idle (default 5 W).
- `Low-power duration (minutes)`: uninterrupted time for which consumption must remain below the idle threshold before a reset is allowed (default 15 minutes, hard minimum 5 minutes).
- `Failures before recovery`: consecutive Home Connect communication failures required before the staged recovery starts (default and hard minimum 3).

The adapter does **not** cut power merely because the appliance is offline. It first emits the Wi-Fi trigger and waits for its configured grace period. Only if communication still has not recovered does it evaluate the power-reset gates: the required states, repeated failures, a numeric non-negative and recent wattage measurement, uninterrupted consumption below the threshold for the full idle period, and separate actor feedback explicitly confirmed as `true`. It then writes `false`, waits 10 seconds, and restores `true`. Feedback `false` is treated as an intentional or already active shutdown and therefore blocks all switching. Missing, stale, invalid, negative, or high consumption also blocks the reset.

At most one power reset is performed in a failure episode. The lock and the preceding Wi-Fi trigger timestamp are persisted in the appliance's `info` states, so an adapter restart does not silently permit another immediate power cut. Further failures cannot produce another power cut until a valid Home Connect `/ro/*` message has demonstrated communication recovery and re-armed the sequence. The external switch should still be designed to restore power safely if ioBroker itself fails.

Initial RO snapshot recovery remains enabled because a temporarily missing snapshot can recover without restarting the appliance. To avoid endlessly querying an internally stuck appliance, background recovery is now limited to three attempts per snapshot and each failed cycle contributes to the power-reset failure prerequisite.

## mDNS discovery and auto-add

Discovery uses the local service:

```text
_homeconnect._tcp.local
```

The adapter exposes discovery results under:

```text
homeconnect-local.0.discovery.enabled
homeconnect-local.0.discovery.lastScan
homeconnect-local.0.discovery.count
homeconnect-local.0.discovery.foundJson
homeconnect-local.0.discovery.matchedJson
homeconnect-local.0.discovery.unmatchedJson
homeconnect-local.0.discovery.matchedCount
homeconnect-local.0.discovery.unmatchedCount
homeconnect-local.0.discovery.updatedHostsCount
homeconnect-local.0.discovery.updatedHostsJson
homeconnect-local.0.discovery.addedDevicesCount
homeconnect-local.0.discovery.addedDevicesJson
homeconnect-local.0.discovery.enabledDevicesCount
homeconnect-local.0.discovery.enabledDevicesJson
homeconnect-local.0.discovery.scanNow
```

Safe automatic actions are conservative:

- `haId` matches may be used automatically.
- MAC matches may be used automatically.
- Brand/type/VIB-only matches are displayed but not auto-added or auto-updated.
- Unmatched discoveries are displayed but not used for automatic configuration changes.
- Discovered IP addresses are preferred over `.local` hostnames.
- Keys, IVs, connection type and profile metadata always come from the profile ZIP, not from mDNS.

When mDNS changes the adapter native configuration during startup, ioBroker may restart the instance. This is expected. The adapter stops the current startup run and connects appliances after the next clean start.

## Object layout

Example structure:

```text
homeconnect-local.0.<haId>.general.*
homeconnect-local.0.<haId>.info.*
homeconnect-local.0.<haId>.network.*
homeconnect-local.0.<haId>.registeredDevices.*
homeconnect-local.0.<haId>.status.*
homeconnect-local.0.<haId>.program.*
homeconnect-local.0.<haId>.availablePrograms.*
homeconnect-local.0.<haId>.options.*
homeconnect-local.0.<haId>.settings.*
homeconnect-local.0.<haId>.events.*
homeconnect-local.0.<haId>.phases.*
homeconnect-local.0.<haId>.commands.*
homeconnect-local.0.<haId>.recovery.*
homeconnect-local.0.<haId>.expertCommands.*
homeconnect-local.0.<haId>.raw.uid_<uid> (optional, only if enableRawStates=true)
```

Important states:

```text
general.connected
info.reconnecting
info.lastSeen
info.lastError
program.RootSelectedProgram
program.RootActiveProgram
program.selectedProgramName
program.activeProgramName
program.startProgramName
program.startOptionsJson
availablePrograms.availableList
availablePrograms.availableJson
settings.PowerState
commands.StartProgram
commands.StartProgramWithOptions
recovery.wifiReconnectRequested
status.eventSummary_de
status.activeEventsJson
```

`general.connected` is used as the ioBroker device online indicator, similar to the official cloud Home Connect adapter.

## Program selection and start commands

The adapter provides several program-related states. The most important ones are:

```text
program.RootSelectedProgram
program.RootActiveProgram
program.startProgramName
program.startOptionsJson
commands.StartProgram
commands.StartProgramWithOptions
```

`program.RootSelectedProgram` is a cloud-adapter-compatible alias for the selected program. Writing this state selects a program on the appliance if the appliance allows selected-program writes.

`program.RootActiveProgram` is a cloud-adapter-compatible alias for the active program. It is mainly useful for status display. Direct writes to active program may immediately start a program on some appliances and should be used carefully.

`program.startProgramName` is a convenience state. Writing a known program name resolves it to the raw program UID and starts through the adapter start logic.

### `commands.StartProgram`

`commands.StartProgram` starts the currently selected program.

It uses the currently known and safe program option states automatically. The adapter only adds automatic options when the option context belongs to the selected program. This avoids accidentally sending stale options from another program.

Typical use:

```text
1. Write program.RootSelectedProgram or select the program at the appliance.
2. Write true to commands.StartProgram.
3. The adapter resets the command state back to false.
```

### `commands.StartProgramWithOptions`

`commands.StartProgramWithOptions` also starts the currently selected program, but it additionally reads explicit options from:

```text
program.startOptionsJson
```

Explicit options from `program.startOptionsJson` win over automatic options for the same UID.

Example:

```json
{
  "finish_in": 7200,
  "options": {
    "Dishcare.Dishwasher.Option.IntensivZone": false,
    "Dishcare.Dishwasher.Option.VarioSpeedPlus": true
  }
}
```

Then trigger:

```text
commands.StartProgramWithOptions = true
```

`start_in` and `finish_in` may be seconds or an object:

```json
{
  "start_in": {
    "hours": 1,
    "minutes": 30
  }
}
```

The `options` object accepts feature names or numeric UID strings. Values are converted through the profile mapping before they are sent to the appliance.

## Command states

`commands.*` states are ioBroker button-like boolean states:

```text
write true  -> execute command
write false -> ignored/reset value
```

After a command is handled, the adapter writes the command state back to `false` with `ack=true`.

Normal commands are sent through local `/ro/values` as command UID with `value=true`. Start commands are special and use `/ro/activeProgram` with a program UID and optional option list.

## German companion states

For selected enum/status states the adapter writes German companion states with suffix `_de` and raw numeric states with suffix `_raw`.

Examples:

```text
status.DoorState
status.DoorState_de
status.DoorState_raw
phases.ProcessPhase
phases.ProcessPhase_de
phases.ProcessPhase_raw
status.ProgramRunDetail.EndTrigger
status.ProgramRunDetail.EndTrigger_de
status.ProgramRunDetail.EndTrigger_raw
```

Known examples:

```text
DoorState Open   -> Offen
DoorState Closed -> Geschlossen
DoorState Locked -> Verriegelt
DoorState Ajar   -> Angelehnt
```

German companion states are currently written for `status`, `phases` and `program` categories. Generic `options` and `settings` states usually use their normal state value plus metadata instead of a `_de` companion state.

## Event summary

Individual Home Connect events are available under:

```text
events.*
```

The adapter also writes a German event summary:

```text
status.eventSummary_de
status.activeEventsJson
```

`status.eventSummary_de` is intended for visualization. Harmless informational events such as a finished program may be suppressed from the active warning summary.

## Write/control safety

The adapter only writes through local Home Connect endpoints and is intentionally conservative.

Writes are mainly enabled when the appliance reports `READWRITE` for the corresponding UID. Some program options are considered writable when the selected program description marks them as writable, even if the global live option state is not writable outside a program context.

Dangerous commands are blocked from normal `commands.*` creation and are only listed under:

```text
expertCommands.blockedList
```

Currently blocked command markers include:

```text
FactoryReset
NetworkReset
DeactivateWiFi
AllowSoftwareUpdate
AllowSoftwareDownload
SoftwareUpdate
SoftwareDownload
```

## Offline appliances

Some appliances, especially washers and dryers, may only be reachable when switched on. This is expected.

The adapter treats failed local socket connections as offline state, not as a fatal adapter error. It reconnects periodically and updates:

```text
general.connected
info.reconnecting
info.lastError
```

## Protocol notes

Local AES mode uses:

- URL: `ws://<ip>:80/homeconnect`
- WebSocket binary frames
- AES-256-CBC stream encryption
- HMAC-SHA256 authentication truncated to 16 bytes
- PSK and IV from the downloaded device profile

Local TLS mode uses:

- URL: `wss://<ip>:443/homeconnect`
- TLS 1.2 with PSK from the downloaded device profile
- Plain Home Connect JSON messages inside the protected WebSocket

Typical local handshake:

1. Appliance sends `/ei/initialValues`.
2. Client responds with app identity.
3. Client requests `/ci/services`.
4. Optional `/ci/authentication` and `/ci/info` depending on CI version.
5. Optional `/iz/info`, `/ei/deviceReady`, `/ni/info` and `/ci/registeredDevices` depending on advertised services.
6. Client requests `/ro/allDescriptionChanges` and `/ro/allMandatoryValues`.
7. Live updates arrive through `/ro/values` and related `/ro/*` notifications.

## Release notes

### 0.0.18

- Splits general and appliance settings into separate tabs and reduces the device table to actionable fields.
- Adds detailed descriptions for recovery wait time, low-power duration and communication failures.
- Creates per-appliance wattage and power-switch feedback inputs plus a boolean power-switch command output for Node-RED.
- Updates adapter version metadata to `0.0.18`.

### 0.0.17

- Prepares version `0.0.17` for release to `main`.
- Updates adapter version metadata and ioBroker news entry.
- Adds release documentation for the 0.0.17 release preparation.
- Contains no functional code changes, no new features and no runtime behavior changes.

## Credits / references

This adapter is MIT licensed. It was built from local protocol observations and the following reference projects:

- https://github.com/bruestel/homeconnect-profile-downloader
- https://github.com/chris-mc1/homeconnect_local_hass
- https://github.com/chris-mc1/homeconnect_websocket
- https://github.com/osresearch/hcpy
- https://github.com/stakach/homeconnect_crystal

## Development

```bash
npm install
npm run build
```

### 0.0.19 development: appliance-specific power and protocol compatibility

The existing boolean `settings.PowerState` interface is retained. The adapter now resolves On/Off from the appliance's own enum and access rights; if Off is unavailable, an explicitly available `BSH.Common.Command.MainsPowerOff` can be used, otherwise writable Standby is considered. It never guesses a raw MainsOff value and never uses external power recovery as a substitute for a user power command. Acknowledgements reflect observed state; check `status.effectivePowerState` and `info.connected` for actual status. The command can be used directly if available. The actual models reported in #60 still require live confirmation.

Initial and live descriptions are merged for access, availability and enum range. For appliances with `fullOptionSet=true`, known writable program options are included even when they are default or false; unknown and read-only options are not invented. The established behavior for false or missing flags is retained for compatibility, and selecting a different program does not reuse the previous program's options. Unexpected reconnect failures back off, while expected offline errors retain the configured reconnect interval. Sending on closed clients is blocked; failed sends immediately cancel their pending response. Optional network info failures no longer abort the handshake. JSON repair remains deliberately limited to the known RO snapshot format, rather than accepting arbitrary malformed messages.

### 0.0.20 development: profile downloader v2 and additional appliance features

The Rust rewrite of [Home Connect Profile Downloader](https://github.com/bruestel/homeconnect-profile-downloader/tree/2.x) retains the v1 JSON field names and appliance XML files. Choose the Home Assistant Local or openHAB ZIP format (not hcpy's account-wide JSON). ZIP profiles are read in memory, without extracting the plaintext key/IV into temporary directories. The importer supports uniquely named XML entries in vendor subdirectories. Tests use synthetic AES and TLS archives; no live cloud download was performed and real appliance keys must never be published.

Newer device features are still discovered from each appliance's own XML and live values, rather than fabricated. Native units for cumulative energy (Wh), water/detergent/softener (ml), laundry load/recommendation (g), and peak spin speed (rpm) follow [HomeConnect Local HASS](https://github.com/chris-mc1/homeconnect_local_hass/tree/dev/custom_components/homeconnect_ws/entity_descriptions). The adapter does not rescale values. Hob EnergyConsumptionIndication is a setting, not a measured energy quantity. MachineCare remaining runs, EcoDry and iDos enum values are available only when the appliance actually reports them.

[go-homeconnect2mqtt v0.20.1](https://github.com/SukramJ/go-homeconnect2mqtt/releases/tag/v0.20.1) documents that some appliances expect identity fields in the order deviceType, deviceName, deviceID. Our serializer already uses that order; a regression test now protects it. No speculative field changes were required.

### 0.0.21 development: event actions and profile diagnostics

Inspired by [HomeConnect Local HASS](https://github.com/chris-mc1/homeconnect_local_hass/tree/dev) and [HomeConnect WebSocket](https://github.com/chris-mc1/homeconnect_websocket/blob/main/src/homeconnect_websocket/entities.py), `status.eventActionsJson` lists active events with their handling mode, severity and currently permitted actions. To explicitly acknowledge or reject an event, write its exact `feature` string from that list to `commands.AcknowledgeEvent` or `commands.RejectEvent` (ack=false). These two former generic boolean command states are now string inputs; the actual protocol expects a numeric event UID, not true. The adapter verifies presence, declared handling and command access/availability and never automatically acknowledges events. Critical/alert, software update and sensitive local confirmation events are blocked. Reject is allowed only for decision events. The command input is cleared after the attempt; the device's own event telemetry remains authoritative. No changes to the existing event summary states.

For issue reports, set `diagnostics.ExportProfile` to true (ack=false), then copy `diagnostics.profileJson`. This is a deliberately restricted capabilities report with model, enum maps, static/live access, availability and handling, excluding profile secrets, network addresses, raw messages, serial numbers and arbitrary raw text. Review before sharing. The report is available offline; enum telemetry is only included when connected. The original XML archives remain local.

The AES transport now bounds outgoing plaintext at 1 MiB and incoming frames at 1 MiB plus encryption overhead, inspired by [go-homeconnect2mqtt v0.20.1](https://github.com/SukramJ/go-homeconnect2mqtt/releases/tag/v0.20.1). Wi-Fi RSSI has dBm metadata. Real-device event actions still need testing.

#### Latest program session and visualization helpers

Devices declaring `BSH.Common.Status.ProgramSessionSummary.Latest` get `program.lastSessionJson` and `program.lastSessionReceivedAt`. The latter records receipt time, not the end of the program. The original value is preserved as JSON when actually supplied by a normal mandatory snapshot or notification; an empty/null report does not erase the last received session. No additional polling or speculative field/unit decoding. The existing `status.ProgramSessionSummary.Latest` remains present when reported. If no data is received, the new states remain unpopulated.

For Node-RED/visualizations, `status.acknowledgeableEventCount` and `status.acknowledgeableEventsText_de` describe currently allowed simple acknowledgements (not decisions). Use `status.eventActionsJson` for the individual feature names and `commands.AcknowledgeEvent` for explicit acknowledgement. Do not send true to the string command. The device's feedback determines whether an event is still pending.

The observed dishwasher session schema (start, end, counter, sequence/configuration/options/details) is now decoded using each appliance's own UID and enum mapping. `program.lastSessionDecodedJson` retains every decoded sequence with raw values, including unknown UIDs. Convenience states: `lastSessionStart`, `lastSessionEnd`, `lastSessionDuration` (seconds), `lastSessionCounter`, `lastSessionProgram` and `lastSessionProgram_de`, `lastSessionEndTrigger` and `lastSessionEndTrigger_de`. Program and end trigger refer to the final sequence; all sequences remain in the JSON. Timestamps retain the device's timezone offset; receipt time is separate. Unknown fields or invalid dates are not fabricated; duration/counter are null when unavailable. No consumption estimates are derived. Use the appliance-supplied counter to deduplicate repeat snapshots rather than counting receipt timestamps.


## 0.1.0 — 2026-12-09

Consolidates the development versions 0.0.19–0.0.21 since 0.0.18.

- Profile-aware PowerState and MainsPowerOff, including live access and availability.
- More robust handshake, snapshot recovery and reconnect backoff.
- fullOptionSet-aware program starts.
- Profile downloader v2 compatibility and in-memory ZIP import.
- Correct native units for supported consumption and load features.
- Explicit event acknowledgement/rejection with safety checks and visualization states.
- Shareable profile capability diagnostics without connection secrets.
- Bounded AES messages.
- Last program session raw and decoded states on appliances reporting them.
- Regression tests for these features.

Existing profiles can be reused. Program session summaries depend on appliance support. Event commands now take an exact feature name rather than a boolean. PowerState writes are restricted to supported, currently writable actions. Recovery remains opt-in. This is a pre-1.0 adapter; device-specific compatibility and real-world write support are not guaranteed.
