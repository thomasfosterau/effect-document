# Apple iWork (`/iwork`)

Read-only Apple iWork readers: Keynote (`.key`, slides with their text, tables, images and notes), Pages (`.pages`, the body's text, structure and images) and Numbers (`.numbers`, table cells), plus the container codec they are built on.

> **Experimental.** iWork files are reverse-engineered binary bundles, so these readers are best-effort: Keynote yields its slides' titles, text, tables, images and presenter notes in the show's order (its slide tree, nested slides after their parent), Pages its body with headings, lists, tables, images, links and character styling, Numbers the cells of its tables. Writing needs Apple's proprietary object-graph schemas and is not supported. Password-protected documents are detected and refused.
>
> Known limits: the Pages reader leaves out headers, footers, comments and objects that don't move with the text without reporting them; charts, shapes without text, movies, groups and equations placed in the text are left out with a `pages.attachmentsSkipped` diagnostic; a page-layout document, which has no body, is read as the text of its text boxes, template text included, with a `pages.noBody` diagnostic.

## Usage

```ts
import * as Effect from "effect/Effect";
import { blocksToText, bytes, convert } from "@thomasfosterau/effect-document";
import * as Keynote from "@thomasfosterau/effect-document/iwork/keynote";
import * as Rtf from "@thomasfosterau/effect-document/rtf";

declare const deck: Uint8Array; // the bytes of a .key file

const program = Effect.gen(function* () {
  const doc = yield* Keynote.makeKeynoteReader().read(bytes(deck));
  // or straight into a writable format; the loss report says what was flattened
  const { content, loss } = yield* convert({
    from: Keynote.format,
    to: Rtf.format,
    input: bytes(deck),
  });
  return { text: blocksToText(doc.blocks), content, loss };
});
```

## Numbers tables

A Numbers sheet is a canvas that can hold several tables, so each table becomes a worksheet: named after its sheet when it is the only one there, or `Sheet::Table` when there are several. (The XLSX writer replaces the colons, which Excel refuses.) A sheet without tables is an empty worksheet.

Cells read as text, numbers (currency included), booleans, dates and errors, and merged ranges are kept. Numbers dates have no time zone and are read as UTC. It keeps no error literal, so every error cell is `#VALUE!`. The rest is reported as a diagnostic, one of each kind with a count:

| Code | What happened |
| --- | --- |
| `numbers.formulasFlattened` | Formulas Excel has no equivalent for are read as their last result. |
| `numbers.durationsConverted` | Durations are read as a number of days, as Excel keeps them. |
| `numbers.formatsApproximated` | A cell is shown otherwise than in Numbers, which formats it in a way Excel can't. |
| `numbers.richTextFlattened` | List items in a cell are read without their bullets or numbers. |
| `numbers.commentsSkipped` | Cell comments are not read. |
| `numbers.drawablesSkipped` | Charts, images, shapes and text boxes on a sheet are not read. |
| `numbers.cellsSkipped` | A cell of an unknown kind is left empty. |
| `numbers.tableMalformed` | With `lenient`, a table that fails to decode is left empty. |

Formulas are read as Excel's: `CellFormula.formula` holds A1 references and Excel's function names, and `result` what Numbers last worked out. A reference to a whole row or column becomes its range without the headers and footers, which Numbers leaves out too, and one to another table names its worksheet. A formula is read as its last result alone when it:

- calls a function Excel lacks, uses for something else or only takes as an array formula (`DURATION`, `PLAINTEXT`, `STOCK`, `INDIRECT`, `TRANSPOSE`);
- holds a duration or a union of ranges;
- gives a date or a duration, which a formula's result has no type for;
- refers to a table whose worksheet shares its name with another.

The two apps differ in what some functions make of unusual arguments (Numbers adds up numbers in text, and reads dates in text by its own locale), so a recalculated result can differ from the stored one.

In a table saved by Numbers before version 5, every formula is read as its last result.

Text styled inside a cell is read as rich text, with the character styling and links listed under [Pages documents](#pages-documents); a cell whose text has none is plain text.

Every column has a width, since Numbers' default is wider than Excel's: its points are converted to characters of 11 point Calibri, Excel's default font. A row has a height only when one was set, as Numbers fits the others to their content. Hidden rows, columns and sheets are read as hidden, rows hidden by a filter included.

Cells keep their number formats as Excel's, in `style.numberFormat` (`displayText` gives the text), custom formats and their rules included. A format can follow from the cell's value: Numbers shows as many decimals as a number has unless told otherwise, and Excel needs a count. Formats Excel has no code for are reported as `numbers.formatsApproximated`:

- weeks and days in a duration are shown as hours, unless days are all it shows, and milliseconds as decimals of a second;
- a custom format with more than two rules keeps only the one for the cell's value, and one that scales by other than thousands is not kept;
- a number in a base other than 10, and a date with a field Excel lacks (the day of the year, the week, the era), have no format.

Checkboxes and star ratings are read as their values. `cellStyles: Option.some(false)` leaves formats out. Fonts, colours and borders are not read, and not reported.

Each app has its own subpath (`/iwork/keynote`, `/iwork/pages`, `/iwork/numbers`); `/iwork` exports all three as namespaces plus `Codec`.

Every reader takes `IworkReaderOptions`, each member an `Option`:

- `limits` (`BundleLimits`): `maxEntries`, the most zip entries (default 10,000); `maxEntrySize`, the largest uncompressed entry (256 MiB); and `maxTotalSize`, the most uncompressed bytes inflated in total (512 MiB). A limit left out or `none` takes its default (`DEFAULT_BUNDLE_LIMITS`). A zip bomb fails with `LimitExceeded` instead of exhausting memory, and the reader's `ParseError` has `code: "LimitExceeded"`. The names, defaults and messages are the same as the OOXML readers' `limits`. Only `Index/*.iwa` components are inflated; media is read on demand with `bundle.readEntry`.
- `lenient`: skip a component that fails to decode, reporting an `iwork.componentSkipped` diagnostic (a logged warning that `convert` collects), instead of failing the whole read.

A document whose `fileFormatVersion` (from `Index/Metadata.iwa`) has a major version outside the range its reader is known to read is still read, with an `iwork.unknownFormatVersion` `notice` diagnostic. The ranges are provisional, the majors of the documents the readers have been run on: Numbers 11 to 26 (its version follows the app's), Keynote 3. Pages has no range yet, so it is not checked.

## Keynote documents

A slide's objects are its shapes, from back to front, those of a group in the group's place:

- a title is a `Placeholder` of type `title` holding a level-1 heading, and other text placeholders are `body` or `obj`; one still empty, and the slide number, are left out;
- text boxes, and shapes with text, are `TextBox`es;
- tables are `TableShape`s, their cells as text in their formats, as in Pages;
- images are `Picture`s with their description and size (`width` and `height` in `attr.data`, in points, before any mask), their files in the document's media bag.

Text is read as [Pages](#pages-documents) text is: lists, character styling and links. `Slide.notes` holds the presenter notes, `Slide.layout` the name of the template slide, `Slide.hidden` whether the show skips it, and `SlideShow.size` the size of the slides in points. Charts, movies, lines, shapes without text and images without a file are counted in a `keynote.objectsSkipped` diagnostic. Skipped slides are read like any other, and not marked. A shape's `geometry` is its place in points, that of a shape in a group being counted from the group's corner; one that is turned is read upright, with a `keynote.rotationSkipped` diagnostic. Flips, masks, builds, transitions, comments, and what a template slide itself shows are not read, and not reported. With `lenient`, a slide that fails to decode is left out with a `keynote.slideMalformed` diagnostic. A package without slide objects is read as the text of its slide components.

The reader has been checked on one real document, of one slide; the rest is tested on packages built from the known message definitions.

## Pages documents

The body is read in order, each paragraph by its styles:

- **Headings** are the paragraphs in the built-in Title and Heading styles, or in styles edited from them; Title and Heading are both level 1. The built-in styles are recognised in every language. A numbered heading is read as a heading, not a list item. A heading's own bold or italic look is not kept, only what its text changes.
- **Lists** nest by level, with their numbering and the number they start at. Labels in scripts the model has no name for (Hiragana, Hebrew) are read as an ordered list without a `numberStyle`.
- **Characters** keep bold, italic, underline, strikethrough, superscript, subscript, small capitals and links, whether from the text or its paragraph's style; a link's underline is not kept. Bold that is only in a font's name, fonts, sizes and colours are not read.
- **Tables** are prose tables: cells as the text they show, by their number formats, styled text kept, merged cells as spans, header and footer rows, and the name as the caption when it is shown.
- **Images** are held in `resources`, with their description as `alt`. **Text boxes** placed in the text are read after the paragraph they are in.
- **Footnotes and endnotes** are read as `Note`s. This has not been checked against a real document.

What a table loses has the codes above with `pages.` for `numbers.`, except that styled text in a cell keeps its lists.

## Documents saved as a directory

A `.key`, `.pages` or `.numbers` can be saved as a folder (a package directory) rather than a single zipped file. The readers take only `Content` bytes, so read a folder bundle in two steps: open it with the codec's `openBundleDirectory`, which reads just the `Index/*.iwa` components (or an inner `Index.zip`) through Effect's `FileSystem` service, under the same `limits` and with the same password-protection check as the readers; then pack those components into an in-memory zip and hand it to the reader. The readers use nothing but the components, except for Pages' and Keynote's images, which are in `Data/`: without them the text reads the same, and the images are reported as left out.

```ts
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { zipSync } from "fflate";
import { blocksToText, bytes } from "@thomasfosterau/effect-document";
import {
  type BundleLimits,
  openBundleDirectory,
} from "@thomasfosterau/effect-document/iwork/codec";
import * as Keynote from "@thomasfosterau/effect-document/iwork/keynote";

const limits: BundleLimits = { maxTotalSize: Option.some(64 * 1024 * 1024) };

const program = Effect.gen(function* () {
  // fails with an IworkError (NotIwork, Encrypted, LimitExceeded, Io, …)
  const bundle = yield* openBundleDirectory("Talk.key", { limits: Option.some(limits) });
  // level 0: store the components, don't spend time compressing them again
  const input = bytes(zipSync(bundle.components, { level: 0 }));
  const doc = yield* Keynote.makeKeynoteReader({ limits: Option.some(limits) }).read(input);
  return blocksToText(doc.blocks);
}).pipe(Effect.provide(NodeFileSystem.layer));
```

The same composition works with `makePagesReader` and `makeNumbersReader`, and with `convert` (pass the repackaged `input`). The program requires `FileSystem` (provided above by `@effect/platform-node`; any platform's layer will do), and `zipSync` comes from [`fflate`](https://www.npmjs.com/package/fflate): add it to your own dependencies (this package already depends on it, so a compatible version dedupes). A runnable version is [`examples/read-iwork-directory.ts`](https://github.com/thomasfosterau/effect-document/blob/trunk/examples/read-iwork-directory.ts).

## Errors

Malformed input fails with the codec's `IworkError`, a `Schema.TaggedError` whose `reason` is one of `NotZip`, `NotIwork` (a zip without `.iwa` components, such as a `.docx`), `LegacyIwork09Unsupported`, `WrongIworkApp` (a document of another iWork app than the reader's, such as a `.key` read as Pages), `Encrypted`, `LimitExceeded`, `Truncated`, `Malformed` or `Io`, and which names the component, object and byte offset it happened at (`component`, `objectId` and `offset`, each an `Option`). The readers wrap it in a `ParseError` whose `reason` repeats the `IworkError`'s reason and location, whose `cause` is the `IworkError`, and whose `code` is `Option.some("LimitExceeded")` when a limit was exceeded.

## The container codec

`@thomasfosterau/effect-document/iwork/codec` exposes the layers the readers use, for working with iWork files directly:

- `openBundle` opens the ZIP bundle and its `.iwa` components, including older documents' nested `Index.zip`; `openBundleDirectory` opens a package saved as a directory (a `.key` folder) through the `FileSystem` service; see [Documents saved as a directory](#documents-saved-as-a-directory) for reading one with the readers.
- `dechunk` / `chunk` handle IWA chunk framing.
- `decompressBlock` / `compressBlock` are Apple's non-standard Snappy block format; the compressor writes literals only, which every Snappy decoder accepts.
- The protobuf wire reader: `parseMessage`, `readVarint` and the field accessors, over `ProtobufReader` from `effect/protobuf`.
- `decodeArchiveStream` decodes archived objects and their messages.
- `readPackageMetadata` reads `Index/Metadata.iwa` (`TSP.PackageMetadata`): the file format version, every component's path and the objects it refers to in other components, and every data file with its path under `Data/` (`None` for the app's own stock images, which the package does not hold).
- `makeObjectResolver` finds an archived object by identifier across components, decoding each component at most once and only when a lookup needs it: the metadata's hints first, then a scan in natural order. `referenceAt` reads the identifier a `TSP.Reference` field names.

`Registry` holds the few reverse-engineered message type ids the readers use; they come from the [keynote-parser](https://github.com/psobot/keynote-parser) v14.4 mapping and can drift between iWork versions.

Test fixtures are vendored from MIT-licensed projects; see `test/fixtures/ATTRIBUTION.md`.

## API reference

The root entry exports the namespaces `Pages`, `Numbers`, `Keynote` and `Codec`; each subpath exports one of them flat.

### `@thomasfosterau/effect-document/iwork/pages`

| Export | Kind | Description |
| --- | --- | --- |
| `IworkReaderOptions` | interface | Options shared by the Pages, Numbers and Keynote readers. |
| `pagesFeatures` | const | The features the Pages profile allows, as a list. |
| `Pages` | const | The Pages (read) profile. |
| `PagesFeature` | type | The features the Pages profile allows, as a type. |
| `makePagesReader` | function | Create a Pages Reader. |
| `sniffPages` | const | The Pages sniffer for `detect`: an iWork package whose root is a `TP.DocumentArchive`. |
| `profile` | const | The Pages profile (alias of `Pages`). |
| `format` | const | The Pages format bundle (read-only) for use with `convert`. |
| `PagesReaderTag` | const | The Context tag for the Pages reader, so a program can depend on a Pages reader and have one provided. |
| `PagesReaderLive` | const | A Layer providing the default Pages reader for `PagesReaderTag`. |

### `@thomasfosterau/effect-document/iwork/numbers`

| Export | Kind | Description |
| --- | --- | --- |
| `IworkReaderOptions` | interface | Options shared by the Pages, Numbers and Keynote readers. |
| `numbersFeatures` | const | The features the Numbers profile allows, as a list. |
| `Numbers` | const | The Numbers (read) profile. |
| `NumbersFeature` | type | The features the Numbers profile allows, as a type. |
| `NumbersReaderOptions` | interface | Options of the Numbers reader. |
| `makeNumbersReader` | function | Create a Numbers Reader. |
| `sniffNumbers` | const | The Numbers sniffer for `detect`: an iWork package with a Keynote/Numbers root and no slide components. |
| `profile` | const | The Numbers profile (alias of `Numbers`). |
| `format` | const | The Numbers format bundle (read-only) for use with `convert`. |
| `NumbersReaderTag` | const | The Context tag for the Numbers reader, so a program can depend on a Numbers reader and have one provided. |
| `NumbersReaderLive` | const | A Layer providing the default Numbers reader for `NumbersReaderTag`. |

### `@thomasfosterau/effect-document/iwork/keynote`

| Export | Kind | Description |
| --- | --- | --- |
| `IworkReaderOptions` | interface | Options shared by the Pages, Numbers and Keynote readers. |
| `keynoteFeatures` | const | The features the Keynote profile allows, as a list. |
| `Keynote` | const | The Keynote (read) profile. |
| `KeynoteFeature` | type | The features the Keynote profile allows, as a type. |
| `makeKeynoteReader` | function | Create a Keynote Reader. |
| `sniffKeynote` | const | The Keynote sniffer for `detect`: an iWork package with slide components. |
| `profile` | const | The Keynote profile (alias of `Keynote`). |
| `format` | const | The Keynote format bundle (read-only) for use with `convert`. |
| `KeynoteReaderTag` | const | The Context tag for the Keynote reader, so a program can depend on a Keynote reader and have one provided. |
| `KeynoteReaderLive` | const | A Layer providing the default Keynote reader for `KeynoteReaderTag`. |

### `@thomasfosterau/effect-document/iwork/codec`

| Export | Kind | Description |
| --- | --- | --- |
| `codecError` | function | Fail at an offset (a shorthand for the codec's many checks). |
| `fromParseError` | function | Convert an effect-parse error (from a framing grammar) into an `IworkError`. |
| `IworkError` | class | The codec's one failure. |
| `IworkErrorReason` | const | Why the codec failed. |
| `isIworkError` | function | Whether a caught value is the codec's `IworkError`. |
| `shiftOffset` | function | Move an error's offset by `by` bytes (an inner buffer's position in its outer one). |
| `toIworkError` | function | Normalise a caught value. |
| `withLocation` | function | Fill in the component / object an error happened in, keeping any already set. |
| `Registry` | namespace | The handful of reverse-engineered iWork message type ids the readers use. |
| `DecompressOptions` | interface | Options for `decompressBlock`. |
| `DEFAULT_MAX_BLOCK_LENGTH` | const | The default `DecompressOptions.maxLength`. |
| `decompressBlock` | function | Decompress one raw Snappy block. |
| `compressBlock` | function | Compress to a valid raw Snappy block using only literal elements. |
| `WIRE_VARINT` | const | Protobuf wire type 0. |
| `WIRE_I64` | const | Protobuf wire type 1. |
| `WIRE_LEN` | const | Protobuf wire type 2. |
| `WIRE_I32` | const | Protobuf wire type 5. |
| `Field` | interface | One protobuf field record. |
| `varint` | const | A base-128 varint, as a `number` (exact up to 2^53), of at most 10 bytes. |
| `field` | const | One field. |
| `message` | const | A whole message. |
| `VarintRead` | interface | A varint read by `readVarint`. |
| `readVarint` | function | Read a base-128 varint at `pos`, returning the value and the new position. |
| `parseMessage` | function | Parse a message into an ordered list of field records. |
| `getVarint` | function | The first varint/fixed value for a field number, if present. |
| `getBytes` | function | The first length-delimited payload for a field number, if present. |
| `getAllBytes` | function | All length-delimited payloads for a field number (e.g. |
| `getAllVarints` | function | All varint/fixed values for a field number. |
| `getBigInt` | function | The first integer for a field number as an exact `bigint`. |
| `getSint` | function | The first zigzag (`sint32`/`sint64`) varint for a field number. |
| `getDouble` | function | The first `double` (64-bit) for a field number. |
| `getFloat` | function | The first `float` (32-bit) for a field number. |
| `PackedType` | type | How the elements of a repeated scalar field are encoded. |
| `getPacked` | function | All values of a repeated scalar field, whether packed (length-delimited runs) or not (one field per value). |
| `decodeUtf8` | function | Decode a length-delimited payload as a UTF-8 string. |
| `DechunkOptions` | interface | Options for `dechunk`. |
| `DEFAULT_MAX_STREAM_LENGTH` | const | The default `DechunkOptions.maxLength`. |
| `dechunk` | function | Decode an `.iwa` file into its concatenated, decompressed Protobuf stream. |
| `chunk` | function | Encode a Protobuf stream into IWA chunks (64 KiB uncompressed blocks). |
| `IworkMessage` | interface | One archived message. |
| `IworkObject` | interface | One archived object. |
| `decodeArchiveStream` | function | Decode a decompressed object stream into its archived objects. |
| `decodeIwa` | function | Decode an `.iwa` file (dechunk + parse the object stream). |
| `IworkBundle` | interface | An opened iWork document. |
| `BundleLimits` | interface | Zip-bomb limits for opening a bundle; any left out (or `none`) take the `DEFAULT_BUNDLE_LIMITS` value. |
| `OpenBundleOptions` | interface | Options for `openBundle` and `openBundleDirectory`. |
| `DEFAULT_BUNDLE_LIMITS` | const | The default `BundleLimits`. |
| `ResolvedBundleLimits` | type | `BundleLimits` with every limit filled in. |
| `openBundle` | function | Open an iWork bundle, inflating only its `.iwa` components. |
| `openBundleDirectory` | function | Open an iWork package saved as a directory (e.g. |
| `compareComponentPaths` | function | Compare paths with their digit runs as numbers, so `Slide-8060.iwa` sorts before `Slide-10000.iwa` and `Slide-8060.iwa` before `Slide-8060-2.iwa`. |
| `ComponentPathOrder` | const | Component paths in natural order, as an `Order` (see `compareComponentPaths`). |
| `componentPaths` | function | The component paths matching a predicate (e.g. |
| `decodeComponent` | function | Decode a single component's archived objects (none if it is absent). |
| `decodeAll` | function | Decode every component's objects, flattened (a whole-document object scan). |
| `METADATA_COMPONENT` | const | `"Index/Metadata.iwa"`, the component holding the package metadata. |
| `PackageMetadata` / `ComponentInfo` / `ComponentReference` / `DataInfo` | interface | What `Index/Metadata.iwa` says about the package, its components and its data files. |
| `readPackageMetadata` | function | A bundle's package metadata; `None` when it has none. |
| `dataInfoOf` | function | The data file with an identifier, if the metadata lists it. |
| `ObjectResolver` | interface | Finds archived objects by identifier across a bundle's components, decoding lazily. |
| `makeObjectResolver` | function | A resolver over a bundle, reading its package metadata first. |
| `referenceAt` | function | The object identifier a `TSP.Reference` field of a message names. |
