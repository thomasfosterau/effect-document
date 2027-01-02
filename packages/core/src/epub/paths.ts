/** The addresses in a book, which go from one of its files to another. */

import * as Option from "effect/Option";

const decoded = (text: string): string =>
  Option.getOrElse(Option.liftThrowable(decodeURIComponent)(text), () => text);

/** Where an address leads: a file of the archive, and the id of a place in it, empty for none. */
export interface Place {
  readonly path: string;
  readonly id: string;
}

/** What an address in the file `from` leads to, if it is in the book. */
export const placeOf = (from: string, url: string): Option.Option<Place> => {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(url)) return Option.none();
  const hash = url.indexOf("#");
  const file = (hash === -1 ? url : url.slice(0, hash)).replace(/\?.*$/s, "");
  const id = hash === -1 ? "" : decoded(url.slice(hash + 1));
  if (file === "") return Option.some({ path: from, id });
  const parts = file.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const part of decoded(file).split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "." && part !== "") parts.push(part);
  }
  return Option.some({ path: parts.join("/"), id });
};
