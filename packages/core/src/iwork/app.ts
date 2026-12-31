/**
 * Which iWork app made a package, from the root object of
 * `Index/Document.iwa` (identifier 1). Pages has its own root type; Keynote's
 * and Numbers' roots share a type id, so those are told apart by Keynote's
 * slide components, or by the root pointing to a show rather than to sheets.
 */

import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import { decodeIwa } from "./archive.ts";
import type { IworkBundle } from "./bundle.ts";
import { getBytes, parseMessage } from "./protobuf.ts";
import {
  DOCUMENT_COMPONENT,
  DOCUMENT_SHOW_FIELD,
  KN_DOCUMENT_ARCHIVE,
  TN_DOCUMENT_SHEETS_FIELD,
  TP_DOCUMENT_ARCHIVE,
} from "./registry.ts";

/** The iWork app a package comes from. */
export type IworkApp = "pages" | "keynote" | "numbers";

/** The app a package comes from, and what says so. */
export interface FoundApp {
  readonly app: IworkApp;
  /** Whether the document root says so; otherwise it is a guess from the component names. */
  readonly certain: boolean;
  readonly why: string;
}

/** A Keynote slide or master-slide component. */
const SLIDE_COMPONENT = /^Index\/(?:Master)?Slide-\d+(?:-\d+)?\.iwa$/;

/** Whether a root of the type Keynote and Numbers share points to a show and to no sheets. */
const pointsToShow = (payload: Uint8Array): boolean => {
  const fields = Result.try(() => parseMessage(payload));
  return (
    Result.isSuccess(fields) &&
    Option.isSome(getBytes(fields.success, DOCUMENT_SHOW_FIELD)) &&
    Option.isNone(getBytes(fields.success, TN_DOCUMENT_SHEETS_FIELD))
  );
};

/** The app `bundle` comes from; a guess when its document root is missing, unreadable or unknown. */
export const appOf = (bundle: IworkBundle): FoundApp => {
  const document = bundle.components[DOCUMENT_COMPONENT];
  const slides = Record.keys(bundle.components).some((path) => SLIDE_COMPONENT.test(path));
  const objects = document === undefined ? undefined : decodeIwa(document);
  const root =
    objects !== undefined && Result.isSuccess(objects)
      ? objects.success.find((iworkObject) => iworkObject.identifier === 1n)?.messages[0]
      : undefined;
  if (root?.type === TP_DOCUMENT_ARCHIVE)
    return {
      app: "pages",
      certain: true,
      why: "iWork package with a TP.DocumentArchive root",
    };
  if (root?.type === KN_DOCUMENT_ARCHIVE) {
    if (slides)
      return { app: "keynote", certain: true, why: "iWork package with slide components" };
    return pointsToShow(root.payload)
      ? { app: "keynote", certain: true, why: "iWork package whose root has a show" }
      : { app: "numbers", certain: true, why: "iWork package with no slide components" };
  }
  return {
    app: slides ? "keynote" : "pages",
    certain: false,
    why: "iWork package with an unrecognised document root",
  };
};
