import { runHomeConnectHandshake } from "./clientHandshake";
import { extractInitialMessageId, parseServiceVersions, serviceKeyForResource } from "./clientProtocol";
import { dumpMessage, parseMessage } from "./message";
import { PendingResponses } from "./pendingResponses";
import { describeResponseCode } from "./responseCodes";
import { createHomeConnectSocket } from "./socketFactory";
import { HomeConnectSocketLike } from "./socket";
import { ConnectionType, HcMessage } from "./types";

const INITIAL_READ_RETRIES = 1;
export const INITIAL_SNAPSHOT_BACKGROUND_RETRY_MS = 30_000;
export const INITIAL_SNAPSHOT_BACKGROUND_MAX_ATTEMPTS = 3;

export interface HomeConnectClientOptions {
  host: string;
  connectionType: ConnectionType | string;
  key: string;
  iv?: string;
  appName: string;
  appId: string;
  log?: Pick<ioBroker.Logger, "debug" | "info" | "warn" | "error">;
  deviceLabel?: string;
  messageHandler?: (message: HcMessage) => Promise<void> | void;
  frameHandler?: (message: HcMessage) => void;
  closeHandler?: (error?: Error) => void;
  communicationFailureHandler?: (error: Error) => void;
}

interface PartialMessageIdentity {
  msgID?: number;
  resource?: string;
}

export class HomeConnectClient {
  private readonly socket: HomeConnectSocketLike;
  private readonly appName: string;
  private readonly appId: string;
  private readonly log?: HomeConnectClientOptions["log"];
  private readonly deviceLabel?: string;
  private readonly messageHandler?: HomeConnectClientOptions["messageHandler"];
  private readonly frameHandler?: HomeConnectClientOptions["frameHandler"];
  private readonly closeHandler?: HomeConnectClientOptions["closeHandler"];
  private readonly communicationFailureHandler?: HomeConnectClientOptions["communicationFailureHandler"];
  private readonly pendingResponses = new PendingResponses();

  private serviceVersions: Record<string, number> = {};
  private sid?: number;
  private lastMsgId?: number;
  private connected = false;
  private handshaking = false;
  private closing = false;
  private socketHandlersAttached = false;
  private readonly initialSnapshotRetryTimers = new Map<string, NodeJS.Timeout>();
  private readonly initialSnapshotRetriesInFlight = new Set<string>();
  private readonly initialSnapshotsReceived = new Set<string>();
  private readonly initialSnapshotRetryAttempts = new Map<string, number>();
  private readonly handleSocketMessageBound = (payload: string): void => void this.handleRawMessage(payload);
  private readonly handleSocketErrorBound = (error: Error): void => this.handleSocketError(error);
  private readonly handleSocketCloseBound = (code: number, reason: string): void => this.handleSocketClose(code, reason);

  public constructor(options: HomeConnectClientOptions) {
    this.socket = createHomeConnectSocket(options);
    this.appName = options.appName;
    this.appId = options.appId;
    this.log = options.log;
    this.deviceLabel = options.deviceLabel;
    this.messageHandler = options.messageHandler;
    this.frameHandler = options.frameHandler;
    this.closeHandler = options.closeHandler;
    this.communicationFailureHandler = options.communicationFailureHandler;
  }

  public async connect(): Promise<void> {
    await this.socket.connect();

    const initialRaw = await this.socket.nextMessage();
    const initial = parseMessage(initialRaw);

    if (initial.resource !== "/ei/initialValues") {
      throw new Error(`First message was ${initial.resource}, expected /ei/initialValues`);
    }

    this.sid = initial.sID;
    this.lastMsgId = extractInitialMessageId(initial);

    this.attachSocketHandlers();
    this.handshaking = true;
    try {
      await runHomeConnectHandshake({
        appName: this.appName,
        appId: this.appId,
        initial,
        getServiceVersions: () => this.serviceVersions,
        send: message => this.send(message),
        sendSync: (message, timeoutMs) => this.sendSync(message, timeoutMs),
        forwardMessage: message => this.forwardMessage(message),
        setServiceVersions: message => this.setServiceVersions(message),
        log: this.log,
      });

      if (this.closing || !this.handshaking) throw new Error("Connection closed during handshake");
      this.connected = true;
    } finally {
      this.handshaking = false;
    }
  }

  public async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    this.connected = false;
    this.handshaking = false;
    this.clearInitialSnapshotRetries();
    this.detachSocketHandlers();
    this.pendingResponses.rejectAll(new Error("Home Connect client closed"));
    await this.socket.close();
  }

  public async readInitialValues(): Promise<void> {
    const resources = ["/ro/allDescriptionChanges", "/ro/allMandatoryValues"];

    for (const resource of resources) {
      let lastError: unknown;

      for (let attempt = 0; attempt <= INITIAL_READ_RETRIES; attempt += 1) {
        try {
          const response = await this.sendSync({ resource, action: "GET" }, 20000);
          if (!Array.isArray(response.data)) throw new Error(`Malformed Home Connect JSON: missing snapshot array for ${resource}`);
          await this.forwardMessage(response);
          lastError = undefined;
          break;
        } catch (error) {
          lastError = error;
          if (attempt < INITIAL_READ_RETRIES && isRetryableInitialReadError(error)) {
            this.log?.warn(`GET ${resource} did not return a usable response, retrying once: ${String(error)}`);
            continue;
          }
          break;
        }
      }

      if (lastError !== undefined) {
        this.log?.warn(`GET ${resource} failed: ${String(lastError)}`);
        this.communicationFailureHandler?.(lastError instanceof Error ? lastError : new Error(String(lastError)));
        if (isRetryableInitialReadError(lastError)) this.scheduleInitialSnapshotRetry(resource);
      }
    }
  }

  private scheduleInitialSnapshotRetry(resource: string): void {
    if (this.closing || !this.connected || this.initialSnapshotsReceived.has(resource) || this.initialSnapshotRetryTimers.has(resource)) return;
    if ((this.initialSnapshotRetryAttempts.get(resource) ?? 0) >= INITIAL_SNAPSHOT_BACKGROUND_MAX_ATTEMPTS) {
      this.log?.warn(`GET ${resource} background retries stopped after ${INITIAL_SNAPSHOT_BACKGROUND_MAX_ATTEMPTS} attempts`);
      return;
    }
    const timer = setTimeout(() => {
      this.initialSnapshotRetryTimers.delete(resource);
      void this.retryInitialSnapshot(resource);
    }, INITIAL_SNAPSHOT_BACKGROUND_RETRY_MS);
    timer.unref?.();
    this.initialSnapshotRetryTimers.set(resource, timer);
    this.log?.warn(`GET ${resource} will be retried in ${INITIAL_SNAPSHOT_BACKGROUND_RETRY_MS / 1000}s while the device remains connected`);
  }

  private async retryInitialSnapshot(resource: string): Promise<void> {
    if (this.closing || !this.connected || this.initialSnapshotRetriesInFlight.has(resource)) return;
    this.initialSnapshotRetriesInFlight.add(resource);
    this.initialSnapshotRetryAttempts.set(resource, (this.initialSnapshotRetryAttempts.get(resource) ?? 0) + 1);
    try {
      const response = await this.sendSync({ resource, action: "GET" }, 20_000);
      if (!Array.isArray(response.data)) throw new Error(`Malformed Home Connect JSON: missing snapshot array for ${resource}`);
      await this.forwardMessage(response);
      this.markInitialSnapshotReceived(resource);
      this.log?.info(`GET ${resource} background retry succeeded`);
    } catch (error) {
      if (this.closing || !this.connected || this.initialSnapshotsReceived.has(resource)) return;
      this.log?.warn(`GET ${resource} background retry failed: ${String(error)}`);
      this.communicationFailureHandler?.(error instanceof Error ? error : new Error(String(error)));
      if (isRetryableInitialReadError(error)) this.scheduleInitialSnapshotRetry(resource);
    } finally {
      this.initialSnapshotRetriesInFlight.delete(resource);
    }
  }

  private markInitialSnapshotReceived(resource: string | undefined): void {
    if (!resource) return;
    this.initialSnapshotsReceived.add(resource);
    this.initialSnapshotRetryAttempts.delete(resource);
    const timer = this.initialSnapshotRetryTimers.get(resource);
    if (timer) clearTimeout(timer);
    this.initialSnapshotRetryTimers.delete(resource);
  }

  private clearInitialSnapshotRetries(): void {
    for (const timer of this.initialSnapshotRetryTimers.values()) clearTimeout(timer);
    this.initialSnapshotRetryTimers.clear();
    this.initialSnapshotRetriesInFlight.clear();
    this.initialSnapshotsReceived.clear();
    this.initialSnapshotRetryAttempts.clear();
  }

  public async writeValue(uid: number, value: unknown): Promise<HcMessage> {
    return this.sendSync({
      resource: "/ro/values",
      action: "POST",
      data: [{ uid, value }],
    }, 20000);
  }

  public async selectProgram(programUid: number, options: Array<{ uid: number; value: unknown }> = []): Promise<HcMessage> {
    return this.sendSync({
      resource: "/ro/selectedProgram",
      action: "POST",
      data: [{
        program: programUid,
        options,
      }],
    }, 20000);
  }

  public async startProgram(programUid: number, options: Array<{ uid: number; value: unknown }> = []): Promise<HcMessage> {
    return this.sendSync({
      resource: "/ro/activeProgram",
      action: "POST",
      data: [{
        program: programUid,
        options,
      }],
    }, 20000);
  }

  private assertCanSend(): void {
    if (this.closing || (!this.connected && !this.handshaking)) throw new Error("Home Connect client is not connected");
  }

  public async send(message: HcMessage): Promise<void> {
    this.assertCanSend();
    const prepared = this.prepareMessage(message);
    const serialized = dumpMessage(prepared);
    this.log?.debug(`HC SEND ${serialized}`);
    await this.socket.send(serialized);
  }

  public async sendSync(message: HcMessage, timeoutMs = 15000): Promise<HcMessage> {
    this.assertCanSend();
    const prepared = this.prepareMessage(message);
    if (prepared.msgID === undefined) {
      throw new Error("Message ID missing after prepareMessage");
    }

    const serialized = dumpMessage(prepared);
    this.log?.debug(`HC SEND ${serialized}`);
    const responsePromise = this.pendingResponses.create(prepared.msgID, prepared.resource, timeoutMs);
    responsePromise.catch(() => undefined);

    try {
      await this.socket.send(serialized);
    } catch (error) {
      this.pendingResponses.reject(prepared.msgID, error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
    const response = await responsePromise;

    if (response.code !== undefined && response.code !== 0) {
      throw new Error(`Home Connect response code ${response.code} (${describeResponseCode(response.code)}) for ${response.resource}`);
    }

    return response;
  }

  private attachSocketHandlers(): void {
    if (this.socketHandlersAttached) return;
    this.socket.on("message", this.handleSocketMessageBound);
    this.socket.on("error", this.handleSocketErrorBound);
    this.socket.on("close", this.handleSocketCloseBound);
    this.socketHandlersAttached = true;
  }

  private detachSocketHandlers(): void {
    if (!this.socketHandlersAttached) return;
    this.socket.off("message", this.handleSocketMessageBound);
    this.socket.off("error", this.handleSocketErrorBound);
    this.socket.off("close", this.handleSocketCloseBound);
    this.socketHandlersAttached = false;
  }

  private logPrefix(): string {
    return this.deviceLabel ? `${this.deviceLabel}: ` : "";
  }

  private prepareMessage(message: HcMessage): HcMessage {
    return {
      ...message,
      sID: message.sID ?? this.sid,
      msgID: message.msgID ?? this.nextMsgId(),
      version: message.version ?? this.serviceVersions[serviceKeyForResource(message.resource)] ?? 1,
    };
  }

  private nextMsgId(): number {
    if (this.lastMsgId === undefined) {
      this.lastMsgId = 1;
    }

    const current = this.lastMsgId;
    this.lastMsgId += 1;
    return current;
  }

  private setServiceVersions(message: HcMessage): void {
    this.serviceVersions = parseServiceVersions(message);
    this.log?.debug(`HC services: ${JSON.stringify(this.serviceVersions)}`);
  }

  private async handleRawMessage(payload: string): Promise<void> {
    this.log?.debug(`HC RECV ${payload}`);

    let message: HcMessage;
    try {
      message = parseMessage(payload);
    } catch (error) {
      const repaired = parseRepairedAllMandatoryValuesResponse(payload, error);
      if (repaired) {
        this.log?.warn(`${repaired.resource}: repaired truncated /ro/allMandatoryValues JSON response`);
        message = repaired;
      } else {
        const identity = extractPartialMessageIdentity(payload);
        const parseError = new Error(`Malformed Home Connect JSON${identity.resource ? ` for ${identity.resource}` : ""}: ${String(error)}`);

        this.log?.warn(parseError.message);
        if (identity.msgID !== undefined && this.pendingResponses.reject(identity.msgID, parseError)) {
          return;
        }

        return;
      }
    }

    this.frameHandler?.(message);

    if (message.action === "RESPONSE" && (message.code === undefined || message.code === 0) && Array.isArray(message.data) &&
      (message.resource === "/ro/allDescriptionChanges" || message.resource === "/ro/allMandatoryValues")) this.markInitialSnapshotReceived(message.resource);

    if (message.action === "RESPONSE" && this.pendingResponses.resolve(message)) {
      return;
    }

    await this.forwardMessage(message);
  }

  private async forwardMessage(message: HcMessage): Promise<void> {
    if (!this.messageHandler) {
      return;
    }

    try {
      await this.messageHandler(message);
    } catch (error) {
      this.log?.error(`Message handler failed: ${String(error)}`);
    }
  }

  private handleSocketError(error: Error): void {
    this.log?.warn(`${this.logPrefix()}Home Connect socket error: ${error.message}`);
    this.pendingResponses.rejectAll(error);
    if (this.handshaking) this.handshaking = false;
    if (this.connected) {
      this.closeHandler?.(error);
    }
  }

  private handleSocketClose(code: number, reason: string): void {
    const message = `Socket closed: ${code} ${reason}`;
    if (reason.includes("Duplicate connection to this deviceID detected")) {
      this.log?.debug(`${this.logPrefix()}Home Connect socket closed: ${code} ${reason}`);
    } else {
      this.log?.warn(`${this.logPrefix()}Home Connect socket closed: ${code} ${reason}`);
    }
    this.connected = false;
    this.handshaking = false;
    this.clearInitialSnapshotRetries();
    this.detachSocketHandlers();
    const error = new Error(message);
    this.pendingResponses.rejectAll(error);
    if (!this.closing) {
      this.closeHandler?.(error);
    }
  }
}

function extractPartialMessageIdentity(payload: string): PartialMessageIdentity {
  const msgIdMatch = payload.match(/"msgID"\s*:\s*(\d+)/);
  const resourceMatch = payload.match(/"resource"\s*:\s*"([^"]+)"/);
  const msgID = msgIdMatch ? Number(msgIdMatch[1]) : undefined;

  return {
    msgID: Number.isFinite(msgID) ? msgID : undefined,
    resource: resourceMatch?.[1],
  };
}

function isMalformedJsonError(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("Malformed Home Connect JSON");
}

/**
 * Some appliances sporadically ignore the first RO snapshot request while they
 * are still completing their device-ready initialization. A late response is
 * still forwarded by handleRawMessage, but retrying also gives appliances that
 * dropped the request a chance to provide their complete initial state.
 */
export function isRetryableInitialReadError(error: unknown): boolean {
  return isMalformedJsonError(error)
    || (error instanceof Error && error.message.startsWith("Timeout waiting for response to /ro/"));
}

export function parseRepairedAllMandatoryValuesResponse(payload: string, error: unknown): HcMessage | undefined {
  if (!isConservativelyRepairableAllMandatoryValues(payload, error)) return undefined;
  const lastBrace = payload.lastIndexOf("}");
  if (lastBrace < 0) return undefined;
  try {
    return parseMessage(`${payload.slice(0, lastBrace)}]${payload.slice(lastBrace)}`);
  } catch {
    return undefined;
  }
}

function isConservativelyRepairableAllMandatoryValues(payload: string, error: unknown): boolean {
  const trimmed = payload.trim();
  const message = error instanceof Error ? error.message : String(error);
  return trimmed.startsWith("{")
    && trimmed.includes('"resource":"/ro/allMandatoryValues"')
    && trimmed.includes('"action":"RESPONSE"')
    && trimmed.includes('"data":[')
    && /Expected.*(,|\]|array)|after array element|Unexpected end/i.test(message)
    && /\}\}\s*$/.test(trimmed);
}
