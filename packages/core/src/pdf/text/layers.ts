/** Which of a file's layers (optional content, ISO 32000-2 §8.11) are hidden when it is opened. */

import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type { PdfFile } from "../cos/file.ts";
import { type PdfDict, type PdfObject, dictOf, isArray, isName, isRef } from "../cos/objects.ts";

/** Whether what belongs to a layer, or to a group of them (`/OCG`, `/OCMD`), is hidden. */
export type IsHidden = (membership?: PdfObject) => boolean;

/** How deep a visibility expression may nest; one deeper hides nothing. */
const MAX_EXPRESSION = 32;

const refsIn = (file: PdfFile, dict: PdfDict, key: string): ReadonlyArray<number> =>
  Option.match(file.lookupArray(dict, key), {
    onNone: () => [],
    onSome: ({ items }) => items.flatMap((item) => (isRef(item) ? [item.num] : [])),
  });

/** The layers, by object number, that the way they are to be used turns on or off when viewed. */
const byUsage = (file: PdfFile, config: PdfDict): ReadonlyArray<readonly [number, boolean]> =>
  Option.match(file.lookupArray(config, "AS"), {
    onNone: () => [],
    onSome: ({ items }) =>
      items.flatMap((item) =>
        Option.match(dictOf(file.resolve(item)), {
          onNone: () => [],
          onSome: (rule) =>
            Option.contains(file.lookupName(rule, "Event"), "View")
              ? refsIn(file, rule, "OCGs").flatMap((num) =>
                  dictOf(file.get(num)).pipe(
                    Option.flatMap((layer) => file.lookupDict(layer, "Usage")),
                    Option.flatMap((usage) => file.lookupDict(usage, "View")),
                    Option.flatMap((view) => file.lookupName(view, "ViewState")),
                    Option.map((state) => [num, state === "OFF"] as const),
                    Option.toArray,
                  ),
                )
              : [],
        }),
      ),
  });

/** The object numbers of the layers hidden by the file's default configuration. */
const hiddenLayers = (file: PdfFile, properties: PdfDict): ReadonlySet<number> => {
  const hidden = new Set<number>();
  const config = file.lookupDict(properties, "D");
  if (Option.isNone(config)) return hidden;
  if (Option.contains(file.lookupName(config.value, "BaseState"), "OFF"))
    refsIn(file, properties, "OCGs").forEach((num) => hidden.add(num));
  refsIn(file, config.value, "ON").forEach((num) => hidden.delete(num));
  refsIn(file, config.value, "OFF").forEach((num) => hidden.add(num));
  byUsage(file, config.value).forEach(([num, isOff]) =>
    isOff ? hidden.add(num) : hidden.delete(num),
  );
  return hidden;
};

/** What tells the hidden layers of a file; nothing is hidden in one without layers. */
export const readLayers = (file: PdfFile): IsHidden => {
  const hidden = Option.match(file.lookupDict(file.catalog, "OCProperties"), {
    onNone: () => new Set<number>(),
    onSome: (properties) => hiddenLayers(file, properties),
  });
  if (hidden.size === 0) return () => false;

  const isOff = (layer?: PdfObject): boolean => isRef(layer) && hidden.has(layer.num);

  /** Whether a visibility expression holds: a layer that is on, or `And`, `Or` or `Not` of others. */
  const holds = (expression: PdfObject, depth: number): boolean => {
    const value = file.resolve(expression);
    if (!isArray(value) || depth > MAX_EXPRESSION) return !isOff(expression);
    const [operator, ...operands] = value.items;
    if (isName(operator, "Not")) return !holds(operands[0] ?? null, depth + 1);
    return isName(operator, "Or")
      ? operands.some((operand) => holds(operand, depth + 1))
      : operands.every((operand) => holds(operand, depth + 1));
  };

  const groupIsHidden = (group: PdfDict): boolean => {
    const expression = group.entries.get("VE");
    if (expression !== undefined) return !holds(expression, 0);
    const listed = group.entries.get("OCGs");
    const members = Option.match(file.lookupArray(group, "OCGs"), {
      onNone: () => (isRef(listed) ? [listed] : []),
      onSome: ({ items }) => items.filter(Predicate.isNotNull),
    });
    if (Array.isReadonlyArrayEmpty(members)) return false;
    const policy = Option.getOrElse(file.lookupName(group, "P"), () => "AnyOn");
    if (policy === "AllOn") return members.some(isOff);
    if (policy === "AnyOff") return !members.some(isOff);
    if (policy === "AllOff") return !members.every(isOff);
    return members.every(isOff);
  };

  return (membership) =>
    isOff(membership) ||
    Option.exists(
      dictOf(file.resolve(membership)),
      (group) => Option.contains(file.lookupName(group, "Type"), "OCMD") && groupIsHidden(group),
    );
};
