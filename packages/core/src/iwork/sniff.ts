/**
 * Recognising an iWork package for `detect`, and which app made it: the
 * bundle opens under the readers' zip limits, and `appOf` says whose it is.
 */

import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { contentToBytes, type Content, type Sniff, type Sniffer } from "../io/index.ts";
import { appOf, type FoundApp, type IworkApp } from "./app.ts";
import { openBundle } from "./bundle.ts";
import { DOCUMENT_COMPONENT } from "./registry.ts";

/** The app `content` comes from, or none when it isn't an iWork package. */
const iworkApp = (content: Content): Option.Option<FoundApp> => {
  const bytes = contentToBytes(content);
  // a zip's local file header: anything else isn't worth opening
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return Option.none();
  const bundle = openBundle(bytes);
  if (Result.isFailure(bundle)) return Option.none();
  return bundle.success.components[DOCUMENT_COMPONENT] === undefined
    ? Option.none()
    : Option.some(appOf(bundle.success));
};

/** The sniffer for one app: certain for its own packages, absent for the others. */
const sniffApp =
  (app: IworkApp): Sniffer =>
  (content) =>
    Option.flatMap(iworkApp(content), (found): Option.Option<Sniff> =>
      found.app === app
        ? Option.some({
            confidence: found.certain ? 0.97 : 0.6,
            evidence: found.why,
          })
        : Option.none(),
    );

/** The Keynote sniffer, for `detect`. */
export const sniffKeynote: Sniffer = sniffApp("keynote");
/** The Numbers sniffer, for `detect`. */
export const sniffNumbers: Sniffer = sniffApp("numbers");
/** The Pages sniffer, for `detect`. */
export const sniffPages: Sniffer = sniffApp("pages");
