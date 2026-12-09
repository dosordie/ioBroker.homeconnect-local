import { featureDescription } from "./powerControl";
import { RunningDevice } from "./runtimeTypes";

// Construct a deliberately narrow allow-list. Never serialize the profile/config
// or raw messages: these contain credentials and private network/device identifiers.
export function profileDiagnosticReport(device: Pick<RunningDevice, "profile" | "connected" | "liveFeatureDescriptions" | "rawValuesByFeature">) {
  const { profile } = device;
  const mapping = profile.featureMapping;
  const features = Object.entries(mapping.featuresByUid).sort(([a], [b]) => a.localeCompare(b)).map(([uid, feature]) => {
    const desc = featureDescription(device, uid);
    const enumType = mapping.enumTypeByUid[uid];
    const raw = device.rawValuesByFeature.get(feature);
    const enumValue = enumType ? mapping.enumValuesByType[enumType]?.[String(raw)] : undefined;
    return {
      uid, feature, access: desc.access, available: desc.available,
      min: desc.min, max: desc.max, fullOptionSet: desc.fullOptionSet,
      handling: desc.handling, level: desc.level,
      enumValues: enumType ? mapping.enumValuesByType[enumType] : undefined,
      // Only include enum telemetry already defined by the device description.
      // Never include arbitrary text, raw network messages, names or IDs.
      currentEnum: device.connected ? enumValue : undefined,
    };
  });
  return { schema: 1, generatedAt: new Date().toISOString(), model: profile.vib, brand: profile.brand, deviceType: profile.type, connectionType: profile.connectionType, connected: device.connected, features };
}
