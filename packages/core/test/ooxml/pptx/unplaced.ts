import * as Match from "effect/Match";
import {
  Picture,
  Placeholder,
  type Shape,
  TableShape,
  TextBox,
} from "@thomasfosterau/effect-document/Document";

/** A shape without its geometry, which the writer gives a shape that has none. */
export const unplaced = (shape: Shape): Shape =>
  Match.valueTags(shape, {
    TextBox: ({ attr, content }): Shape => new TextBox({ attr, content }),
    Placeholder: ({ attr, placeholderType, idx, content }) =>
      new Placeholder({ attr, placeholderType, idx, content }),
    Picture: ({ attr, src, alt }) => new Picture({ attr, src, alt }),
    TableShape: ({ attr, table }) => new TableShape({ attr, table }),
  });
