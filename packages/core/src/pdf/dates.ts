/** PDF's dates (`D:20240506070809+10'00'`), to and from the W3CDTF text `Document.meta` holds. */

import * as Option from "effect/Option";
import { metaDate } from "../io/metaDates.ts";

/** A date's digits as far as they are given, and its offset from UTC. The mark and the apostrophes are often missing. */
const PDF_DATE =
  /^(?:D:)?\s*(\d{4})(\d\d)?(\d\d)?(?:(\d\d)(\d\d)?(\d\d)?)?(?:([+-])(\d\d)'?(\d\d)?'?|Z.*)?\s*$/;

/** A PDF date as W3CDTF, as precise as it is given; none when it is no date. A time without an offset is taken as UTC. */
export const readPdfDate = (text: string): Option.Option<string> => {
  const match = PDF_DATE.exec(text);
  if (match === null) return Option.none();
  const [, year, month, day, hour, minute = "00", second, sign, hours, minutes = "00"] = match;
  const date = [year, month, day].filter((part) => part !== undefined).join("-");
  const zone = sign === undefined ? "Z" : `${sign}${hours}:${minutes}`;
  const time =
    hour === undefined
      ? ""
      : `T${hour}:${minute}${second === undefined ? "" : `:${second}`}${zone}`;
  return Option.as(metaDate(date + time), date + time);
};

/** A W3CDTF date as a PDF date; none when it is no date. */
export const writePdfDate = (text: string): Option.Option<string> =>
  Option.map(metaDate(text), ({ year, month, day, time }) => {
    const clock = Option.match(time, {
      onNone: () => "",
      onSome: ({ hour, minute, second, zone }) =>
        `${hour}${minute}${Option.getOrElse(second, () => "00")}` +
        (zone === "Z" ? zone : `${zone.replace(":", "'")}'`),
    });
    return `D:${year}${[month, day].flatMap(Option.toArray).join("")}${clock}`;
  });
