/**
 * A deck's sections, which PowerPoint keeps as an extension of the
 * presentation: a name and the ids of the slides under it.
 */

import * as Option from "effect/Option";
import type { Slide } from "../../schema/index.ts";
import { escapeAttr, findChild, findChildren, getAttr, type XmlElement } from "../shared/index.ts";

const NS_P14 = "http://schemas.microsoft.com/office/powerpoint/2010/main";
const SECTIONS = "{521415D9-36F7-43E2-AB2F-B90AF26B5E84}";
/** PowerPoint's name for the section of slides in no other, as every slide is in one. */
const DEFAULT_SECTION = "Default Section";

/** The children of `el` named `name`, none without `el`. */
const within = (name: string, el?: XmlElement): ReadonlyArray<XmlElement> =>
  el === undefined ? [] : findChildren(el, name);

/** The name of each slide's section, by the slide's id in the presentation. */
export const readSections = (presentation: XmlElement): ReadonlyMap<string, string> =>
  new Map(
    within("ext", findChild(presentation, "extLst"))
      .flatMap((ext) => within("section", findChild(ext, "sectionLst")))
      .flatMap((section) =>
        within("sldId", findChild(section, "sldIdLst")).map(
          (slide) => [getAttr(slide, "id") ?? "", getAttr(section, "name") ?? ""] as const,
        ),
      ),
  );

/** The sections of slides whose ids count from `firstId`, as the presentation's `p:extLst`; nothing when no slide names one. */
export const sectionsXml = (slides: ReadonlyArray<Slide>, firstId: number): string => {
  if (slides.every(({ section }) => Option.isNone(section))) return "";
  const sections: Array<{ readonly name: string; readonly ids: Array<number> }> = [];
  for (const [index, slide] of slides.entries()) {
    const name = Option.getOrElse(slide.section, () => DEFAULT_SECTION);
    const last = sections.at(-1);
    if (last?.name === name) last.ids.push(firstId + index);
    else sections.push({ name, ids: [firstId + index] });
  }
  const list = sections
    .map(({ name, ids }, index) => {
      const id = `{00000000-0000-4000-8000-${(index + 1).toString(16).toUpperCase().padStart(12, "0")}}`;
      const members = ids.map((slide) => `<p14:sldId id="${slide}"/>`).join("");
      return `<p14:section name="${escapeAttr(name)}" id="${id}"><p14:sldIdLst>${members}</p14:sldIdLst></p14:section>`;
    })
    .join("");
  return `<p:extLst><p:ext uri="${SECTIONS}"><p14:sectionLst xmlns:p14="${NS_P14}">${list}</p14:sectionLst></p:ext></p:extLst>`;
};
