/**
 * Minimal zero-dependency protobuf wire encoder/decoder for Feishu / Lark
 * WebSocket long-connection frames (`pbbp2.Frame`).
 *
 * Schema:
 *   message Header {
 *     string key = 1;
 *     string value = 2;
 *   }
 *   message Frame {
 *     uint64 SeqID = 1;
 *     uint64 LogID = 2;
 *     int32 service = 3;
 *     int32 method = 4;            // 0 = CONTROL (ping/pong), 1 = DATA (event)
 *     repeated Header headers = 5;
 *     string payload_encoding = 6;
 *     string payload_type = 7;
 *     bytes payload = 8;
 *     string LogIDNew = 9;
 *   }
 */

export interface FeishuFrameHeader {
  key: string;
  value: string;
}

export interface FeishuFrame {
  seqId: bigint;
  logId: bigint;
  service: number;
  method: number;
  headers: FeishuFrameHeader[];
  payloadEncoding?: string;
  payloadType?: string;
  payload?: Uint8Array;
  logIdNew?: string;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function writeVarint(out: number[], value: bigint): void {
  let v = value < 0n ? BigInt.asUintN(64, value) : value;
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
}

function readVarint(buf: Uint8Array, offset: number): { value: bigint; next: number } {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const byte = buf[pos++]!;
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: result, next: pos };
    shift += 7n;
    if (shift > 64n) throw new Error("Protobuf varint overflow");
  }
  throw new Error("Truncated protobuf varint");
}

function writeTag(out: number[], fieldNumber: number, wireType: number): void {
  writeVarint(out, BigInt((fieldNumber << 3) | wireType));
}

function writeBytes(out: number[], fieldNumber: number, data: Uint8Array): void {
  writeTag(out, fieldNumber, 2);
  writeVarint(out, BigInt(data.length));
  for (let i = 0; i < data.length; i++) out.push(data[i]!);
}

function writeString(out: number[], fieldNumber: number, value: string): void {
  writeBytes(out, fieldNumber, encoder.encode(value));
}

function encodeHeader(header: FeishuFrameHeader): Uint8Array {
  const out: number[] = [];
  if (header.key) writeString(out, 1, header.key);
  if (header.value) writeString(out, 2, header.value);
  return new Uint8Array(out);
}

function decodeHeader(buf: Uint8Array): FeishuFrameHeader {
  let key = "";
  let value = "";
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    pos = tag.next;
    const field = Number(tag.value >> 3n);
    const wire = Number(tag.value & 7n);
    if (wire === 2) {
      const len = readVarint(buf, pos);
      pos = len.next;
      const end = pos + Number(len.value);
      const slice = buf.subarray(pos, end);
      pos = end;
      if (field === 1) key = decoder.decode(slice);
      else if (field === 2) value = decoder.decode(slice);
    } else {
      pos = skipField(buf, pos, wire);
    }
  }
  return { key, value };
}

function skipField(buf: Uint8Array, pos: number, wire: number): number {
  if (wire === 0) return readVarint(buf, pos).next;
  if (wire === 1) return pos + 8;
  if (wire === 2) {
    const len = readVarint(buf, pos);
    return len.next + Number(len.value);
  }
  if (wire === 5) return pos + 4;
  throw new Error(`Unsupported protobuf wire type: ${wire}`);
}

export function encodeFeishuFrame(frame: FeishuFrame): Uint8Array {
  const out: number[] = [];
  if (frame.seqId !== 0n) {
    writeTag(out, 1, 0);
    writeVarint(out, frame.seqId);
  }
  if (frame.logId !== 0n) {
    writeTag(out, 2, 0);
    writeVarint(out, frame.logId);
  }
  if (frame.service !== 0) {
    writeTag(out, 3, 0);
    writeVarint(out, BigInt(frame.service));
  }
  if (frame.method !== 0) {
    writeTag(out, 4, 0);
    writeVarint(out, BigInt(frame.method));
  }
  for (const h of frame.headers) {
    writeBytes(out, 5, encodeHeader(h));
  }
  if (frame.payloadEncoding) writeString(out, 6, frame.payloadEncoding);
  if (frame.payloadType) writeString(out, 7, frame.payloadType);
  if (frame.payload && frame.payload.length > 0) writeBytes(out, 8, frame.payload);
  if (frame.logIdNew) writeString(out, 9, frame.logIdNew);
  return new Uint8Array(out);
}

export function decodeFeishuFrame(buf: Uint8Array): FeishuFrame {
  const frame: FeishuFrame = {
    seqId: 0n,
    logId: 0n,
    service: 0,
    method: 0,
    headers: [],
  };
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    pos = tag.next;
    const field = Number(tag.value >> 3n);
    const wire = Number(tag.value & 7n);
    if (wire === 0) {
      const val = readVarint(buf, pos);
      pos = val.next;
      if (field === 1) frame.seqId = val.value;
      else if (field === 2) frame.logId = val.value;
      else if (field === 3) frame.service = Number(BigInt.asIntN(32, val.value));
      else if (field === 4) frame.method = Number(BigInt.asIntN(32, val.value));
    } else if (wire === 2) {
      const len = readVarint(buf, pos);
      pos = len.next;
      const end = pos + Number(len.value);
      const slice = buf.subarray(pos, end);
      pos = end;
      if (field === 5) frame.headers.push(decodeHeader(slice));
      else if (field === 6) frame.payloadEncoding = decoder.decode(slice);
      else if (field === 7) frame.payloadType = decoder.decode(slice);
      else if (field === 8) frame.payload = new Uint8Array(slice);
      else if (field === 9) frame.logIdNew = decoder.decode(slice);
    } else {
      pos = skipField(buf, pos, wire);
    }
  }
  return frame;
}

export function getFrameHeader(frame: FeishuFrame, key: string): string | undefined {
  return frame.headers.find((h) => h.key === key)?.value;
}
