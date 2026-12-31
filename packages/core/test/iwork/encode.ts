/** Protobuf and archive-stream encoders for building test input. */

export const encodeVarint = (value: number | bigint): number[] => {
  let xValue = BigInt(value);
  const out: number[] = [];
  do {
    let numberValue = Number(xValue & 0x7fn);
    xValue >>= 7n;
    if (xValue > 0n) numberValue |= 0x80;
    out.push(numberValue);
  } while (xValue > 0n);
  return out;
};
export const varintField = (field: number, value: number | bigint): number[] => [
  ...encodeVarint(field * 8),
  ...encodeVarint(value),
];
export const lenField = (field: number, body: ReadonlyArray<number>): number[] => [
  ...encodeVarint(field * 8 + 2),
  ...encodeVarint(body.length),
  ...body,
];
export const fixedField = (field: number, wire: 1 | 5, raw: ArrayBuffer): number[] => [
  ...encodeVarint(field * 8 + wire),
  ...new Uint8Array(raw),
];
export const f64 = (count: number): ArrayBuffer => {
  const dataView = new DataView(new ArrayBuffer(8));
  dataView.setFloat64(0, count, true);
  return dataView.buffer;
};
export const f32 = (count: number): ArrayBuffer => {
  const dataView = new DataView(new ArrayBuffer(4));
  dataView.setFloat32(0, count, true);
  return dataView.buffer;
};
export const i64 = (count: bigint): ArrayBuffer => {
  const dataView = new DataView(new ArrayBuffer(8));
  dataView.setBigInt64(0, count, true);
  return dataView.buffer;
};

/** An LZVN stream of pure literals (sml_l / lrg_l opcodes) ending in an eos opcode. */
const lzvnLiterals = (data: Uint8Array | ReadonlyArray<number>): number[] => {
  const out: number[] = [];
  let pos = 0;
  while (pos < data.length) {
    const smallest = Math.min(data.length - pos, 271);
    if (smallest <= 15) out.push(0xe0 | smallest);
    else out.push(0xe0, smallest - 16);
    for (let index = 0; index < smallest; index++) out.push(data[pos + index]!);
    pos += smallest;
  }
  out.push(0x06, 0, 0, 0, 0, 0, 0, 0); // end-of-stream opcode
  return out;
};

const le32 = (value: number): number[] => [
  value & 0xff,
  (value >> 8) & 0xff,
  (value >> 16) & 0xff,
  (value >> 24) & 0xff,
];

/** An LZFSE container (`bvx*` blocks) holding `stream` as one `bvx-` (raw) or `bvxn` (LZVN) block. */
export const bvxContainer = (
  stream: Uint8Array | ReadonlyArray<number>,
  block: "raw" | "lzvn",
): Uint8Array => {
  const body = block === "raw" ? [...stream] : lzvnLiterals(stream);
  return new Uint8Array([
    0x62,
    0x76,
    0x78,
    block === "raw" ? 0x2d : 0x6e, // bvx- / bvxn
    ...le32(stream.length),
    ...(block === "lzvn" ? le32(body.length) : []),
    ...body,
    0x62,
    0x76,
    0x78,
    0x24, // bvx$
  ]);
};

/** One archived-object record: length-prefixed ArchiveInfo, then the payloads. */
export const record = (
  identifier: number | bigint | "none",
  messages: ReadonlyArray<{ readonly type: number; readonly payload: ReadonlyArray<number> }>,
): number[] => {
  const info = [
    ...(identifier === "none" ? [] : varintField(1, identifier)),
    ...messages.flatMap((message) =>
      lenField(2, [...varintField(1, message.type), ...varintField(3, message.payload.length)]),
    ),
  ];
  return [...encodeVarint(info.length), ...info, ...messages.flatMap((message) => message.payload)];
};
