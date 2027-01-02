/** The declarations of a `style` attribute that say what a document can. */

import * as HashMap from "effect/HashMap";
import * as Option from "effect/Option";

export type Styles = HashMap.HashMap<string, string>;

/** The declarations of a `style` attribute, the last of each property. A `;` in quotes or brackets ends none. */
export const stylesOf = (source: string): Styles =>
  HashMap.fromIterable(
    (source.match(/(?:"[^"]*"|'[^']*'|\([^)]*\)|[^;])+/g) ?? []).flatMap(
      (declaration): ReadonlyArray<readonly [string, string]> => {
        const colon = declaration.indexOf(":");
        return colon < 0
          ? []
          : [
              [
                declaration.slice(0, colon).trim().toLowerCase(),
                declaration
                  .slice(colon + 1)
                  .replace(/!\s*important\s*$/i, "")
                  .trim(),
              ],
            ];
      },
    ),
  );

/** A property's value, in lower case. */
export const styleOf = (styles: Styles, property: string): string =>
  Option.getOrElse(HashMap.get(styles, property), () => "").toLowerCase();
