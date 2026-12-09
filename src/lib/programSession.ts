export const LATEST_PROGRAM_SESSION = "BSH.Common.Status.ProgramSessionSummary.Latest";

// The appliance's actual schema is not yet known. Preserve its payload exactly,
// including strings, arrays and zero, without guessing at units or timestamps.
export function serializeProgramSession(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  return JSON.stringify(raw);
}
