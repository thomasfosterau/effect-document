/** Attributes read as the values they hold. */

import * as Option from "effect/Option";
import { getAttr, type XmlElement } from "../shared/index.ts";

/** An integer attribute of `el` (if given), if it has a valid one. */
export const intAttr = (name: string, el?: XmlElement): Option.Option<number> => {
  const value = Number.parseInt((el === undefined ? undefined : getAttr(el, name)) ?? "", 10);
  return Number.isFinite(value) ? Option.some(value) : Option.none();
};

/** An `xsd:boolean` attribute that is there and true. */
export const isOn = (name: string, el?: XmlElement): boolean => {
  const value = el === undefined ? "" : getAttr(el, name);
  return value === "1" || value === "true";
};
