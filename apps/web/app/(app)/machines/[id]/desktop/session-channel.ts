const HEADER_LENGTH = 116;
const PAYLOAD_OFFSET = HEADER_LENGTH + 4;
const CHUNK = 1024;
const RESEND_AFTER = 1000;
const CLIENT_VERSION = "1.2.0.0";

const OUTPUT = 1;
const HANDSHAKE_REQUEST = 5;
const HANDSHAKE_RESPONSE = 6;
const HANDSHAKE_COMPLETE = 7;
const FLAG = 10;
const TERMINATE = new Uint8Array([0, 0, 0, 2]);

type Message = { type: string; sequence: number; id: string; payloadType: number; payload: Uint8Array };
type Bytes = Uint8Array<ArrayBuffer>;

const toBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

function toId(bytes: Uint8Array) {
  const hex = [...bytes.subarray(8, 16), ...bytes.subarray(0, 8)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
}

function decode(buffer: ArrayBuffer): Message {
  const view = new DataView(buffer);
  return {
    type: new TextDecoder().decode(new Uint8Array(buffer, 4, 32)).replace(/[\0 ]+$/, ""),
    sequence: Number(view.getBigInt64(48)),
    id: toId(new Uint8Array(buffer, 64, 16)),
    payloadType: view.getUint32(112),
    payload: new Uint8Array(buffer, view.getUint32(0) + 4),
  };
}

async function encode(type: string, sequence: number, flags: number, payloadType: number, payload: Bytes) {
  const bytes = new Uint8Array(PAYLOAD_OFFSET + payload.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, HEADER_LENGTH);
  bytes.fill(32, 4, 36);
  bytes.set(new TextEncoder().encode(type), 4);
  view.setUint32(36, 1);
  view.setBigUint64(40, BigInt(Date.now()));
  view.setBigInt64(48, BigInt(sequence));
  view.setBigUint64(56, BigInt(flags));
  crypto.getRandomValues(bytes.subarray(64, 80));
  bytes.set(new Uint8Array(await crypto.subtle.digest("SHA-256", payload)), 80);
  view.setUint32(112, payloadType);
  view.setUint32(HEADER_LENGTH, payload.length);
  bytes.set(payload, PAYLOAD_OFFSET);
  return bytes;
}

export class SessionChannel {
  binaryType = "arraybuffer";
  protocol = "";
  readyState: number = WebSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;

  private readonly socket: WebSocket;
  private readonly resending: ReturnType<typeof setInterval>;
  private readonly unconfirmed = new Map<number, { bytes: Bytes; sentAt: number }>();
  private readonly early = new Map<number, Message>();
  private sending = Promise.resolve();
  private nextSequence = 0;
  private expected = 0;

  constructor({ url, token }: { url: string; token: string }) {
    this.socket = new WebSocket(url);
    this.socket.binaryType = "arraybuffer";
    this.socket.onopen = () =>
      this.socket.send(
        JSON.stringify({
          MessageSchemaVersion: "1.0",
          RequestId: crypto.randomUUID(),
          TokenValue: token,
          ClientId: crypto.randomUUID(),
          ClientVersion: CLIENT_VERSION,
        }),
      );
    this.socket.onmessage = ({ data }) => {
      if (data instanceof ArrayBuffer) this.receive(decode(data));
    };
    this.socket.onerror = (event) => this.onerror?.(event);
    this.socket.onclose = ({ code, reason }) => {
      clearInterval(this.resending);
      this.readyState = WebSocket.CLOSED;
      this.onclose?.({ code, reason });
    };
    this.resending = setInterval(() => this.resend(), RESEND_AFTER / 2);
  }

  send(data: Uint8Array) {
    for (let start = 0; start < data.length; start += CHUNK) this.stream(OUTPUT, data.slice(start, start + CHUNK));
  }

  close() {
    if (this.readyState >= WebSocket.CLOSING) return;
    if (this.readyState === WebSocket.OPEN) this.stream(FLAG, TERMINATE);
    this.readyState = WebSocket.CLOSING;
    void this.sending.finally(() => this.socket.close());
  }

  private stream(payloadType: number, payload: Bytes) {
    const sequence = this.nextSequence++;
    this.post("input_stream_data", sequence, 0, payloadType, payload, (bytes) =>
      this.unconfirmed.set(sequence, { bytes, sentAt: Date.now() }),
    );
  }

  private post(
    type: string,
    sequence: number,
    flags: number,
    payloadType: number,
    payload: Bytes,
    sent?: (bytes: Bytes) => void,
  ) {
    this.sending = this.sending.then(async () => {
      const bytes = await encode(type, sequence, flags, payloadType, payload);
      if (this.socket.readyState !== WebSocket.OPEN) return;
      this.socket.send(bytes);
      sent?.(bytes);
    });
  }

  private resend() {
    const [oldest] = this.unconfirmed.values();
    if (!oldest || this.socket.readyState !== WebSocket.OPEN || Date.now() - oldest.sentAt < RESEND_AFTER) return;
    oldest.sentAt = Date.now();
    this.socket.send(oldest.bytes);
  }

  private receive(message: Message) {
    if (message.type === "acknowledge") {
      const { AcknowledgedMessageSequenceNumber: sequence } = JSON.parse(new TextDecoder().decode(message.payload));
      this.unconfirmed.delete(sequence);
    }
    if (message.type === "channel_closed") this.socket.close();
    if (message.type !== "output_stream_data") return;

    const confirmation = {
      AcknowledgedMessageType: message.type,
      AcknowledgedMessageId: message.id,
      AcknowledgedMessageSequenceNumber: message.sequence,
      IsSequentialMessage: true,
    };
    this.post("acknowledge", 0, 3, 0, toBytes(confirmation));
    if (message.sequence >= this.expected) this.early.set(message.sequence, message);
    for (let next = this.early.get(this.expected); next; next = this.early.get(this.expected)) {
      this.early.delete(this.expected++);
      this.handle(next);
    }
  }

  private handle({ payloadType, payload }: Message) {
    if (payloadType === OUTPUT) this.onmessage?.({ data: payload.slice().buffer });
    if (payloadType === HANDSHAKE_REQUEST) this.answerHandshake(payload);
    if (payloadType === HANDSHAKE_COMPLETE && this.readyState === WebSocket.CONNECTING) {
      this.readyState = WebSocket.OPEN;
      this.onopen?.();
    }
  }

  private answerHandshake(payload: Uint8Array) {
    const { RequestedClientActions: actions } = JSON.parse(new TextDecoder().decode(payload)) as {
      RequestedClientActions: { ActionType: string }[];
    };
    const processed = actions.map(({ ActionType }) => {
      const known = ActionType === "SessionType";
      return { ActionType, ActionStatus: known ? 1 : 3, ActionResult: null, Error: known ? "" : "Unsupported" };
    });
    this.stream(
      HANDSHAKE_RESPONSE,
      toBytes({ ClientVersion: CLIENT_VERSION, ProcessedClientActions: processed, Errors: [] }),
    );
  }
}
