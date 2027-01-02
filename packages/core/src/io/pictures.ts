/** The pictures of a document, as the formats that hold picture files write and size them. */

import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import {
  Attributes,
  contentId,
  EMU_PER_INCH,
  emuExtent,
  type Image,
  imageInfo,
  Resource,
  resourceIdOf,
  type Resources,
  resourceUrl,
  sameResource,
} from "../schema/index.ts";
import { emuOf, inches } from "./lengths.ts";

/** A picture's size in EMU as the attributes a document keeps it in. */
export const sizeAttributes = ([width, height]: readonly [number, number]): Attributes =>
  Attributes.make({ data: Option.some({ width: inches(width), height: inches(height) }) });

/** A media bag as a reader fills it, each content once: {@link addResource} copies the bag for each. */
export class MediaBag {
  private readonly files: Record<string, Resource> = {};

  get resources(): Resources {
    return this.files;
  }

  /** Put a file in the bag, if it is not there. Its address. */
  add(resource: Resource): string {
    const base = contentId(resource.bytes);
    let id = base;
    for (let count = 1; ; count++) {
      const existing = this.files[id];
      if (existing === undefined) this.files[id] = resource;
      if (existing === undefined || sameResource(existing, resource)) return resourceUrl(id);
      id = `${base}-${count}`;
    }
  }
}

/** What the address of a picture leads to: a file the document has, or an address outside it. */
export type PictureContent =
  | { readonly _tag: "File"; readonly resource: Resource }
  | { readonly _tag: "Address"; readonly url: string };

const decodeBase64 = Schema.decodeOption(Schema.Uint8ArrayFromBase64);

/** The file in a base64 `data:` address. */
const inlineFile = (url: string): Option.Option<Resource> => {
  const [, mediaType = "", data = ""] = /^data:([^;,]+)[^,]*;base64,(.*)$/s.exec(url) ?? [];
  return mediaType === ""
    ? Option.none()
    : Option.map(decodeBase64(data), (bytes) => new Resource({ mediaType, bytes }));
};

/** What the picture at `url` is, or none when the media bag lacks it. */
export const pictureContent = (bag: Resources, url: string): Option.Option<PictureContent> => {
  const id = resourceIdOf(url);
  const resource = Option.isSome(id) ? Option.fromUndefinedOr(bag[id.value]) : inlineFile(url);
  return Option.match(resource, {
    onNone: () =>
      Option.isSome(id) || url === "" || url.startsWith("data:")
        ? Option.none<PictureContent>()
        : Option.some<PictureContent>({ _tag: "Address", url }),
    onSome: (file) => Option.some<PictureContent>({ _tag: "File", resource: file }),
  });
};

/** The size of a picture that gives none, in EMU. */
const UNKNOWN = [3 * EMU_PER_INCH, 2 * EMU_PER_INCH] as const;

/** A picture's own size, made to fit `textWidth`. */
const naturalSize = (source: PictureContent, textWidth: number): readonly [number, number] => {
  const info = Predicate.isTagged(source, "File")
    ? imageInfo(source.resource.bytes)
    : Option.none();
  const [width, height] = Option.match(info, {
    onNone: () => UNKNOWN,
    onSome: (known) => {
      const { cx, cy } = emuExtent(known);
      return [cx, cy] as const;
    },
  });
  const scale = Math.min(1, textWidth / width);
  return [width * scale, height * scale];
};

const isLength = Predicate.or(Predicate.isString, Predicate.isNumber);

/** The size in EMU a picture is drawn at: its attributes' `width` and `height`, one of them giving the other, or its own size. */
export const drawnSize = (
  attr: Image["attr"],
  source: PictureContent,
  textWidth: number,
): readonly [number, number] => {
  const given = (name: string) =>
    Option.flatMap(attr, ({ data }) => data).pipe(
      Option.flatMap((data) => Option.liftPredicate(data[name], isLength)),
      Option.flatMap((length) => emuOf(String(length), textWidth)),
    );
  const [width, height] = naturalSize(source, textWidth);
  const own = [given("width"), given("height")] as const;
  return [
    Option.getOrElse(own[0], () =>
      Option.match(own[1], { onNone: () => width, onSome: (h) => (h * width) / height }),
    ),
    Option.getOrElse(own[1], () =>
      Option.match(own[0], { onNone: () => height, onSome: (weight) => (weight * height) / width }),
    ),
  ];
};

/** Whether an image has attributes a drawing has no place for. */
export const hasOtherAttributes = ({ attr }: Pick<Image, "attr">): boolean =>
  Option.exists(
    Option.flatMap(attr, (value) => value.data),
    (data) => Object.keys(data).some((key) => key !== "width" && key !== "height"),
  );
