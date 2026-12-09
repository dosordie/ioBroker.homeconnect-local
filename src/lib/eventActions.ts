import { DANGEROUS_COMMAND_MARKERS } from "./constants";
import { activeEventSummaryItems } from "./eventSummary";
import { featureDescription, featureUid, isFeatureWritable } from "./powerControl";
import { RunningDevice } from "./runtimeTypes";

export const ACKNOWLEDGE_EVENT = "BSH.Common.Command.AcknowledgeEvent";
export const REJECT_EVENT = "BSH.Common.Command.RejectEvent";
export type EventAction = "acknowledge" | "reject";
type EventContext = Pick<RunningDevice, "profile" | "liveFeatureDescriptions" | "eventValuesByFeature">;

export function isEventActionCommand(feature: string): boolean {
  return feature === ACKNOWLEDGE_EVENT || feature === REJECT_EVENT;
}

export function eventActionCommand(action: EventAction): string {
  return action === "acknowledge" ? ACKNOWLEDGE_EVENT : REJECT_EVENT;
}

function isPresent(value: unknown): boolean {
  // Confirmed is already acknowledged; do not send a second decision.
  return typeof value === "string" && value.trim().split(".").pop()?.toLowerCase() === "present";
}

function isBlockedEvent(feature: string, level: string): boolean {
  return DANGEROUS_COMMAND_MARKERS.some(marker => feature.toLowerCase().includes(marker.toLowerCase()))
    || /confirmpermanentremotestart|confirmactionatappliance|connectlocalwifi/i.test(feature)
    || ["alert", "critical"].includes(level);
}

export function resolveEventAction(context: EventContext, action: EventAction, requested: unknown): { uid: number; value: number; feature: string } | undefined {
  // Only an exact, explicit feature name. A boolean or arbitrary raw UID is not a valid command.
  if (typeof requested !== "string" || !requested.includes(".Event.")) return undefined;
  const uid = featureUid(context, requested);
  const command = eventActionCommand(action);
  const commandUid = featureUid(context, command);
  if (!uid || !commandUid || !isPresent(context.eventValuesByFeature.get(requested))) return undefined;
  const description = featureDescription(context, uid);
  const handling = description.handling?.toLowerCase();
  if (isBlockedEvent(requested, description.level?.toLowerCase() ?? "")) return undefined;
  if (action === "reject" ? handling !== "decision" : handling !== "acknowledge" && handling !== "decision") return undefined;
  if (!isFeatureWritable(context, commandUid, true)) return undefined;
  return { uid: Number.parseInt(commandUid, 16), value: Number.parseInt(uid, 16), feature: requested };
}

export function eventActionItems(context: EventContext) {
  return activeEventSummaryItems(context.eventValuesByFeature).map(item => {
    const uid = featureUid(context, item.feature);
    const desc = uid ? featureDescription(context, uid) : {};
    return {
      ...item, uid, level: desc.level ?? "", handling: desc.handling ?? "",
      canAcknowledge: !!resolveEventAction(context, "acknowledge", item.feature),
      canReject: !!resolveEventAction(context, "reject", item.feature),
    };
  });
}

/** Simple notifications only, never decision events in a generic acknowledgement UI. */
export function eventAcknowledgementSummary(items: ReturnType<typeof eventActionItems>): { count: number; text_de: string } {
  const pending = items.filter(item => item.canAcknowledge && item.handling.toLowerCase() === "acknowledge");
  return { count: pending.length, text_de: pending.map(item => item.text_de).join(", ") };
}
