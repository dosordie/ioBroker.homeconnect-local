import { normalizedAccess } from "./optionWriteability";
import { ApplianceProfile, FeatureDescription } from "./types";

export const POWER_SETTING = "BSH.Common.Setting.PowerState";
export const MAINS_POWER_OFF = "BSH.Common.Command.MainsPowerOff";
type DescriptionContext = { profile: ApplianceProfile; liveFeatureDescriptions?: Map<string, FeatureDescription> };
export interface PowerAction { uid: number; value: number | boolean; feature: string }

export function featureUid(context: DescriptionContext, feature: string): string | undefined {
  return Object.entries(context.profile.featureMapping.featuresByUid).find(([, name]) => name === feature)?.[0];
}

export function featureDescription(context: DescriptionContext, uid: string): FeatureDescription {
  return { ...context.profile.featureMapping.featureDescriptionsByUid?.[uid], ...context.liveFeatureDescriptions?.get(uid) };
}

function booleanValue(value: unknown): boolean | undefined {
  if (value === true || value === 1 || /^(true|1)$/i.test(String(value))) return true;
  if (value === false || value === 0 || /^(false|0)$/i.test(String(value))) return false;
  return undefined;
}

export function mergeFeatureDescription(previous: FeatureDescription | undefined, change: Record<string, unknown>): FeatureDescription {
  const next = { ...previous };
  for (const key of ["access", "handling", "level"] as const) {
    if (typeof change[key] === "string" && change[key].trim()) next[key] = change[key];
  }
  for (const key of ["available", "fullOptionSet"] as const) {
    const value = booleanValue(change[key]);
    if (value !== undefined) next[key] = value;
  }
  for (const key of ["min", "max"] as const) {
    if (change[key] !== undefined && change[key] !== null && change[key] !== "" && Number.isFinite(Number(change[key]))) next[key] = Number(change[key]);
  }
  return next;
}

export function isFeatureWritable(context: DescriptionContext, uid: string, command = false): boolean {
  const desc = featureDescription(context, uid);
  const access = normalizedAccess(desc.access);
  if (command) return desc.available === true && ["write", "writeonly", "readwrite"].includes(access);
  return desc.available !== false && ["write", "readwrite"].includes(access);
}

export function powerRequest(value: unknown): boolean | undefined {
  const bool = booleanValue(value);
  if (bool !== undefined) return bool;
  const name = String(value).trim().split(".").pop()?.toLowerCase();
  if (name === "on" || name === "ein") return true;
  if (name === "off" || name === "mainsoff" || name === "standby" || name === "aus") return false;
  return undefined;
}

export function powerLabel(context: DescriptionContext, raw: unknown): string | undefined {
  const uid = featureUid(context, POWER_SETTING);
  const type = uid && context.profile.featureMapping.enumTypeByUid[uid];
  const label = type && context.profile.featureMapping.enumValuesByType[type]?.[String(raw)];
  return label ? label.split(".").pop() : undefined;
}

function settingAction(context: DescriptionContext, label: string): PowerAction | undefined {
  const uid = featureUid(context, POWER_SETTING);
  if (!uid || !isFeatureWritable(context, uid)) return undefined;
  const type = context.profile.featureMapping.enumTypeByUid[uid];
  const desc = featureDescription(context, uid);
  const values = context.profile.featureMapping.enumValuesByType[type] ?? {};
  for (const [raw, name] of Object.entries(values)) {
    const value = Number(raw);
    if (!Number.isInteger(value) || name.split(".").pop()?.toLowerCase() !== label.toLowerCase()) continue;
    if (desc.min !== undefined && value < desc.min || desc.max !== undefined && value > desc.max) continue;
    return { uid: Number.parseInt(uid, 16), value, feature: POWER_SETTING };
  }
  return undefined;
}

export function resolvePowerAction(context: DescriptionContext, on: boolean): PowerAction | undefined {
  if (on) return settingAction(context, "On");
  const off = settingAction(context, "Off");
  if (off) return off;
  const command = featureUid(context, MAINS_POWER_OFF);
  // Only an explicitly available appliance command, never an assumed 0 or a physical power reset.
  if (command && isFeatureWritable(context, command, true)) return { uid: Number.parseInt(command, 16), value: true, feature: MAINS_POWER_OFF };
  return settingAction(context, "Standby");
}

export function fullOptionSetRequired(context: DescriptionContext): boolean {
  return ["BSH.Common.Root.SelectedProgram", "BSH.Common.Root.ActiveProgram"].some(feature => {
    const uid = featureUid(context, feature);
    return uid !== undefined && featureDescription(context, uid).fullOptionSet === true;
  });
}
