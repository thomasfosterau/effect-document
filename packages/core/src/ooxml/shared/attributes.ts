/** Attributes read as the values they hold. */

import * as HashMap from "effect/HashMap";
import * as Option from "effect/Option";
import { getAttr, type XmlElement } from "./xml.ts";

/** An integer attribute of `el` (if given), if it has a valid one. */
export const intAttr = (name: string, el?: XmlElement): Option.Option<number> => {
  const value = Number.parseInt((el === undefined ? undefined : getAttr(el, name)) ?? "", 10);
  return Number.isFinite(value) ? Option.some(value) : Option.none();
};

/** The inches of each unit a length may name (`ST_UniversalMeasure`), as Strict files have them do. */
const INCHES: HashMap.HashMap<string, number> = HashMap.make(
  ["in", 1],
  ["cm", 1 / 2.54],
  ["mm", 1 / 25.4],
  ["pt", 1 / 72],
  ["pc", 1 / 6],
  ["pi", 1 / 6],
);

/** A length attribute of `el` (if given): a number of its usual unit, `perInch` to the inch, or one that names its own. */
export const lengthAttr = (
  name: string,
  perInch: number,
  el?: XmlElement,
): Option.Option<number> => {
  const text = (el === undefined ? undefined : getAttr(el, name)) ?? "";
  const size = Option.liftPredicate(Number.parseFloat(text), Number.isFinite);
  const inches = HashMap.get(INCHES, text.slice(-2));
  return Option.isNone(inches)
    ? size
    : Option.map(size, (count) => Math.round(count * inches.value * perInch));
};

/** Whether an `xsd:boolean` attribute is there and false. */
export const isOff = (name: string, el: XmlElement): boolean => {
  const value = getAttr(el, name);
  return value === "0" || value === "false";
};

/** An `xsd:boolean` attribute that is there and true. */
export const isOn = (name: string, el?: XmlElement): boolean => {
  const value = el === undefined ? "" : getAttr(el, name);
  return value === "1" || value === "true";
};
