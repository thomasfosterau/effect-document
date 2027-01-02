/** The encoding of text that says nothing else: UTF-16 when it starts with that byte-order mark, else UTF-8. */
export const textEncodingOf = (bytes: Uint8Array): "utf-8" | "utf-16le" | "utf-16be" =>
  bytes[0] === 0xff && bytes[1] === 0xfe
    ? "utf-16le"
    : bytes[0] === 0xfe && bytes[1] === 0xff
      ? "utf-16be"
      : "utf-8";
