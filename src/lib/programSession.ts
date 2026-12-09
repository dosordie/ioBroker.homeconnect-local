import { normalizeUid } from "./ids";
import { displayNameForProgram } from "./programStates";
import { translateEnumValue } from "./enumTranslations";
import type { FeatureMapping } from "./types";

export const LATEST_PROGRAM_SESSION = "BSH.Common.Status.ProgramSessionSummary.Latest";
const END_TRIGGER = "BSH.Common.Status.ProgramRunDetail.EndTrigger";

export function serializeProgramSession(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  return JSON.stringify(raw);
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

// The session uses decimal numeric UIDs on the wire, as observed on SN65ZX07CE.
// Explicit 0x-prefixed text is also accepted; never silently treat decimal text as hex.
function sessionUid(raw: unknown): string | undefined {
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) return normalizeUid(raw);
  if (typeof raw === "string" && /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw))) return normalizeUid(Number(raw));
  if (typeof raw === "string" && /^0x[0-9a-f]+$/i.test(raw)) return normalizeUid(raw);
  return undefined;
}

function timestamp(raw: unknown): string | undefined {
  return typeof raw === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(raw) && Number.isFinite(Date.parse(raw)) ? raw : undefined;
}

function decodeEntries(raw: unknown, mapping: FeatureMapping) {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(item => {
    const entry = record(item);
    if (!entry || !("value" in entry)) return [];
    const uid = sessionUid(entry.uid);
    const feature = uid ? mapping.featuresByUid[uid] : undefined;
    const enumType = uid ? mapping.enumTypeByUid[uid] : undefined;
    const enumValue = enumType ? mapping.enumValuesByType[enumType]?.[String(entry.value)] : undefined;
    return [{ uid: entry.uid, uidHex: uid, feature, rawValue: entry.value, value: enumValue ?? entry.value,
      text_de: enumValue === undefined ? undefined : translateEnumValue(feature, enumValue, entry.value) }];
  });
}

export function decodeProgramSession(raw: unknown, mapping: FeatureMapping) {
  let payload = raw;
  if (typeof payload === "string") {
    try { payload = JSON.parse(payload); } catch { return undefined; }
  }
  const session = record(payload);
  if (!session) return undefined;
  const start = timestamp(session.start);
  const end = timestamp(session.end);
  const elapsed = start && end ? (Date.parse(end) - Date.parse(start)) / 1000 : undefined;
  const durationSeconds = elapsed !== undefined && elapsed >= 0 ? elapsed : undefined;
  const counter = typeof session.counter === "number" && Number.isSafeInteger(session.counter) && session.counter >= 0 ? session.counter : undefined;
  if (!start && !end && counter === undefined && !Array.isArray(session.sequence)) return undefined;
  const sequence = (Array.isArray(session.sequence) ? session.sequence : []).flatMap(item => {
    const stage = record(item);
    if (!stage) return [];
    const configuration = record(stage.configuration);
    const uid = sessionUid(configuration?.program);
    const feature = uid ? mapping.featuresByUid[uid] : undefined;
    const program = feature?.includes(".Program.") ? feature : undefined;
    return [{
      programUid: configuration?.program, programUidHex: uid, program,
      program_de: program ? displayNameForProgram(program) : undefined,
      options: decodeEntries(configuration?.options, mapping),
      details: decodeEntries(stage.details, mapping),
    }];
  });
  const last = sequence[sequence.length - 1];
  const endTrigger = last?.details.find(item => item.feature === END_TRIGGER);
  return { start, end, durationSeconds, counter, sequence,
    program: last?.program, program_de: last?.program_de,
    endTrigger: typeof endTrigger?.value === "string" ? endTrigger.value : undefined,
    endTrigger_de: endTrigger?.text_de,
  };
}
