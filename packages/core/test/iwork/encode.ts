/** Protobuf and archive-stream encoders for building test input. */

export const encodeVarint = (v: number | bigint): number[] => {
  let x = BigInt(v);
  const out: number[] = [];
  do {
    let b = Number(x & 0x7fn);
    x >>= 7n;
    if (x > 0n) b |= 0x80;
    out.push(b);
  } while (x > 0n);
  return out;
};
export const varintField = (field: number, v: number | bigint): number[] => [
  ...encodeVarint(field * 8),
  ...encodeVarint(v),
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
export const f64 = (n: number): ArrayBuffer => {
  const v = new DataView(new ArrayBuffer(8));
  v.setFloat64(0, n, true);
  return v.buffer;
};
export const f32 = (n: number): ArrayBuffer => {
  const v = new DataView(new ArrayBuffer(4));
  v.setFloat32(0, n, true);
  return v.buffer;
};
export const i64 = (n: bigint): ArrayBuffer => {
  const v = new DataView(new ArrayBuffer(8));
  v.setBigInt64(0, n, true);
  return v.buffer;
};

/** An LZVN stream of pure literals (sml_l / lrg_l opcodes) ending in an eos opcode. */
export const lzvnLiterals = (data: Uint8Array | ReadonlyArray<number>): number[] => {
  const out: number[] = [];
  let pos = 0;
  while (pos < data.length) {
    const n = Math.min(data.length - pos, 271);
    if (n <= 15) out.push(0xe0 | n);
    else out.push(0xe0, n - 16);
    for (let i = 0; i < n; i++) out.push(data[pos + i]!);
    pos += n;
  }
  out.push(0x06, 0, 0, 0, 0, 0, 0, 0); // end-of-stream opcode
  return out;
};

const le32 = (v: number): number[] => [
  v & 0xff,
  (v >> 8) & 0xff,
  (v >> 16) & 0xff,
  (v >> 24) & 0xff,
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
    ...messages.flatMap((m) =>
      lenField(2, [...varintField(1, m.type), ...varintField(3, m.payload.length)]),
    ),
  ];
  return [...encodeVarint(info.length), ...info, ...messages.flatMap((m) => m.payload)];
};
