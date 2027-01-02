/** The names TeX has for signs, and what kind of thing each is. */

import * as Array from "effect/Array";
import * as HashMap from "effect/HashMap";
import * as HashSet from "effect/HashSet";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import type { MathRow } from "./ast.ts";

/**
 * Names and their characters, from LaTeX and amssymb. The first name of a
 * character is the one that is written for it.
 */
const SYMBOLS =
  // Greek
  "alpha α beta β gamma γ delta δ epsilon ϵ varepsilon ε zeta ζ eta η theta θ vartheta ϑ iota ι " +
  "kappa κ varkappa ϰ lambda λ mu μ nu ν xi ξ pi π varpi ϖ rho ρ varrho ϱ sigma σ varsigma ς tau τ " +
  "upsilon υ phi ϕ varphi φ chi χ psi ψ omega ω digamma ϝ " +
  "Gamma Γ Delta Δ Theta Θ Lambda Λ Xi Ξ Pi Π Sigma Σ Upsilon Υ Phi Φ Psi Ψ Omega Ω " +
  // operators
  "pm ± mp ∓ times × div ÷ cdot ⋅ ast ∗ star ⋆ circ ∘ bullet ∙ cap ∩ cup ∪ uplus ⊎ sqcap ⊓ sqcup ⊔ " +
  "vee ∨ lor ∨ wedge ∧ land ∧ setminus ∖ smallsetminus ∖ wr ≀ diamond ⋄ bigtriangleup △ bigtriangledown ▽ " +
  "triangleleft ◁ triangleright ▷ oplus ⊕ ominus ⊖ otimes ⊗ oslash ⊘ odot ⊙ dagger † ddagger ‡ amalg ⨿ " +
  "ltimes ⋉ rtimes ⋊ dotplus ∔ barwedge ⊼ boxplus ⊞ boxminus ⊟ boxtimes ⊠ boxdot ⊡ " +
  // relations
  "leq ≤ le ≤ geq ≥ ge ≥ neq ≠ ne ≠ equiv ≡ sim ∼ simeq ≃ approx ≈ cong ≅ doteq ≐ propto ∝ asymp ≍ " +
  "ll ≪ gg ≫ leqslant ⩽ geqslant ⩾ lesssim ≲ gtrsim ≳ prec ≺ succ ≻ preceq ⪯ succeq ⪰ " +
  "subset ⊂ supset ⊃ subseteq ⊆ supseteq ⊇ subsetneq ⊊ supsetneq ⊋ sqsubseteq ⊑ sqsupseteq ⊒ sqsubset ⊏ sqsupset ⊐ " +
  "in ∈ ni ∋ owns ∋ notin ∉ mid ∣ nmid ∤ parallel ∥ nparallel ∦ perp ⟂ vdash ⊢ dashv ⊣ models ⊨ vDash ⊨ Vdash ⊩ " +
  "smile ⌣ frown ⌢ bowtie ⋈ triangleq ≜ coloneqq ≔ nsim ≁ ncong ≇ nleq ≰ ngeq ≱ nless ≮ ngtr ≯ nsubseteq ⊈ nsupseteq ⊉ " +
  // arrows
  "leftarrow ← gets ← rightarrow → to → leftrightarrow ↔ uparrow ↑ downarrow ↓ updownarrow ↕ " +
  "Leftarrow ⇐ Rightarrow ⇒ Leftrightarrow ⇔ Uparrow ⇑ Downarrow ⇓ Updownarrow ⇕ mapsto ↦ longmapsto ⟼ " +
  "longleftarrow ⟵ longrightarrow ⟶ longleftrightarrow ⟷ Longleftarrow ⟸ Longrightarrow ⟹ implies ⟹ impliedby ⟸ " +
  "Longleftrightarrow ⟺ iff ⟺ hookleftarrow ↩ hookrightarrow ↪ leftharpoonup ↼ leftharpoondown ↽ rightharpoonup ⇀ " +
  "rightharpoondown ⇁ rightleftharpoons ⇌ nearrow ↗ searrow ↘ swarrow ↙ nwarrow ↖ leadsto ⇝ rightsquigarrow ⇝ " +
  "twoheadrightarrow ↠ rightleftarrows ⇄ leftrightarrows ⇆ nrightarrow ↛ nleftarrow ↚ nRightarrow ⇏ " +
  // other signs
  "infty ∞ partial ∂ nabla ∇ forall ∀ exists ∃ nexists ∄ neg ¬ lnot ¬ emptyset ∅ varnothing ∅ hbar ℏ ell ℓ Re ℜ Im ℑ " +
  "wp ℘ aleph ℵ beth ℶ gimel ℷ imath ı jmath ȷ prime ′ backprime ‵ angle ∠ measuredangle ∡ top ⊤ bot ⊥ flat ♭ natural ♮ sharp ♯ " +
  "clubsuit ♣ diamondsuit ♢ heartsuit ♡ spadesuit ♠ triangle △ square □ Box □ blacksquare ■ checkmark ✓ maltese ✠ " +
  "therefore ∴ because ∵ degree ° surd √ eth ð mho ℧ complement ∁ S § P ¶ copyright © pounds £ AA Å " +
  "ldots … dots … dotsc … cdots ⋯ dotsb ⋯ dotsm ⋯ dotsi ⋯ vdots ⋮ ddots ⋱ colon : " +
  // large operators
  "sum ∑ prod ∏ coprod ∐ int ∫ iint ∬ iiint ∭ iiiint ⨌ oint ∮ oiint ∯ oiiint ∰ bigcap ⋂ bigcup ⋃ biguplus ⨄ bigsqcup ⨆ bigvee ⋁ " +
  "bigwedge ⋀ bigoplus ⨁ bigotimes ⨂ bigodot ⨀ " +
  // brackets
  "langle ⟨ rangle ⟩ lfloor ⌊ rfloor ⌋ lceil ⌈ rceil ⌉ lbrace { rbrace } lbrack [ rbrack ] vert | lvert | rvert | " +
  "Vert ‖ lVert ‖ rVert ‖ llbracket ⟦ rrbracket ⟧ lgroup ⟮ rgroup ⟯ ulcorner ⌜ urcorner ⌝ llcorner ⌞ lrcorner ⌟ backslash \\";

const pairs = (table: string): ReadonlyArray<readonly [string, string]> => {
  const words = table.split(" ");
  return words.flatMap((word, index) =>
    index % 2 === 0 ? [[word, words[index + 1] ?? ""] as const] : [],
  );
};

const BY_NAME = HashMap.fromIterable(pairs(SYMBOLS));

/** The names of characters that TeX takes as they are, so none is written. */
const PLAIN = HashSet.make(":", "[", "]", "|");

/** The characters with another command than the table's first, and ones like them. */
const OTHERS: ReadonlyArray<readonly [character: string, tex: string]> = [
  ["−", "-"],
  ["·", "\\cdot"],
  ["µ", "\\mu"],
  ["ℎ", "h"],
  ["Ω", "\\Omega"],
  ["∥", "\\parallel"],
  ["⊥", "\\bot"],
  ["\u2329", "\\langle"],
  ["\u232a", "\\rangle"],
  ["\u3008", "\\langle"],
  ["\u3009", "\\rangle"],
  ["{", "\\{"],
  ["}", "\\}"],
  ["‖", "\\|"],
  ["#", "\\#"],
  ["$", "\\$"],
  ["%", "\\%"],
  ["&", "\\&"],
  ["_", "\\_"],
  ["^", "\\hat{}"],
  ["~", "\\sim"],
  ["'", "'"],
];

// module constants are joined by a call and not by a spread, which a bundler keeps when nothing uses it
const BY_CHARACTER = HashMap.fromIterable<string, string>(
  Array.appendAll(
    pairs(SYMBOLS)
      .filter(([, text]) => !HashSet.has(PLAIN, text))
      .map(([name, text]) => [text, `\\${name}`] as const)
      .toReversed(),
    OTHERS,
  ),
);

/** The character a command stands for, by its name without the backslash. */
export const characterOf = (name: string): Option.Option<string> => HashMap.get(BY_NAME, name);

/** A character in TeX: its command, or itself. */
export const texOf = (text: string): string =>
  Option.getOrElse(HashMap.get(BY_CHARACTER, text), () => text);

/** Functions that TeX has a command for. */
export const FUNCTIONS = HashSet.fromIterable(
  (
    "arccos arcsin arctan arg cos cosh cot coth csc deg det dim exp gcd hom inf ker lg lim liminf " +
    "limsup ln log max min Pr sec sin sinh sup tan tanh"
  ).split(" "),
);

/** Of those, the ones whose scripts go under and over them. */
const STACKING_FUNCTIONS = HashSet.fromIterable(
  "det gcd inf lim liminf limsup max min Pr sup".split(" "),
);

export const INTEGRALS = HashSet.fromIterable("∫∬∭⨌∮∯∰");

/** Operators that are set large, with what they range over under and over them, but for integrals. */
export const LARGE = HashSet.fromIterable("∑∏∐⋂⋃⨄⨆⋁⋀⨁⨂⨀∫∬∭⨌∮∯∰");

/** Signs that stand between two sides, where what an operator applies to ends. */
export const RELATIONS = HashSet.fromIterable("=<>≤≥≠≡∼≃≈≅≐∝≍≪≫⩽⩾≲≳≺≻⪯⪰⊂⊃⊆⊇∈∋∉→←↔⇒⇐⇔⟹⟸⟺↦≜≔,;");

/** Spaces by their commands, as the characters that are as wide. */
const SPACES: ReadonlyArray<readonly [command: string, text: string]> = [
  ["\\,", "\u2009"],
  ["\\:", "\u205f"],
  ["\\;", "\u2004"],
  ["\\quad", "\u2003"],
  ["\\ ", "\u00a0"],
];

/** Every command for a space, without its backslash. */
export const SPACE_COMMANDS: ReadonlyArray<readonly [command: string, text: string]> =
  Array.appendAll(
    SPACES.map(([command, text]) => [command.slice(1), text] as const),
    [
      [">", "\u205f"],
      ["enspace", "\u2002"],
      ["thinspace", "\u2009"],
      ["medspace", "\u205f"],
      ["thickspace", "\u2004"],
    ],
  );

const SPACE_BY_CHARACTER = HashMap.fromIterable<string, string>(
  Array.appendAll(
    SPACES.map(([command, text]) => [text, command] as const),
    [
      ["\u2002", "\\enspace"],
      ["\u2005", "\\:"],
      ["\u2006", "\\,"],
      ["\u2008", "\\,"],
      ["\u200a", "\\,"],
      ["\u202f", "\\,"],
      [" ", "\\ "],
    ],
  ),
);

export const spaceCommand = (text: string): Option.Option<string> =>
  HashMap.get(SPACE_BY_CHARACTER, text);

/** A mark over, under or around something: its command, the one for a wide body, and the character that it is. */
interface Mark {
  readonly name: string;
  readonly wide: string;
  readonly character: string;
  /** What draws it: an accent, a line, or a bracket, and the last two over or under, or a box. */
  readonly kind: "accent" | "over" | "under" | "braceOver" | "braceUnder" | "box";
}

const accent = (name: string, character: string, wide = name): Mark => ({
  name,
  wide,
  character,
  kind: "accent",
});

const MARKS: ReadonlyArray<Mark> = [
  accent("hat", "\u0302", "widehat"),
  accent("tilde", "\u0303", "widetilde"),
  accent("vec", "\u20d7", "overrightarrow"),
  accent("bar", "\u0304", "bar"),
  accent("check", "\u030c"),
  accent("breve", "\u0306"),
  accent("acute", "\u0301"),
  accent("grave", "\u0300"),
  accent("dot", "\u0307"),
  accent("ddot", "\u0308"),
  accent("dddot", "\u20db"),
  accent("mathring", "\u030a"),
  accent("overleftarrow", "\u20d6"),
  accent("overleftrightarrow", "\u20e1"),
  { name: "overline", wide: "overline", character: "\u0305", kind: "over" },
  { name: "underline", wide: "underline", character: "\u0332", kind: "under" },
  { name: "overbrace", wide: "overbrace", character: "⏞", kind: "braceOver" },
  { name: "boxed", wide: "boxed", character: "\u20de", kind: "box" },
  { name: "underbrace", wide: "underbrace", character: "⏟", kind: "braceUnder" },
];

/** The mark of a command. */
export const markOf = (command: string): Option.Option<Mark> =>
  Option.fromUndefinedOr(MARKS.find(({ name, wide }) => name === command || wide === command));

/** Every command for a mark, with the mark's name. */
export const MARK_COMMANDS = MARKS.flatMap(({ name, wide }) =>
  Array.dedupe([name, wide]).map((command) => [command, name] as const),
);

/** The characters that marks are on their own, and the ones that go on a letter. */
const SPACING_MARKS = HashMap.make(
  ["^", "\u0302"],
  ["ˆ", "\u0302"],
  ["~", "\u0303"],
  ["˜", "\u0303"],
  ["¯", "\u0304"],
  ["ˇ", "\u030c"],
  ["˘", "\u0306"],
  ["´", "\u0301"],
  ["`", "\u0300"],
  ["˙", "\u0307"],
  ["¨", "\u0308"],
  ["˚", "\u030a"],
  ["⃑", "\u20d7"],
);

/** The mark that a character is, if it goes with one. */
export const markByCharacter = (character: string): Option.Option<Mark> => {
  const own = Option.getOrElse(HashMap.get(SPACING_MARKS, character), () => character);
  return Option.fromUndefinedOr(MARKS.find((mark) => mark.character === own));
};

/** Whether a base's scripts go under and over it without being told to. */
export const stacksItself = ([node, ...more]: MathRow): boolean => {
  if (node === undefined || Array.isReadonlyArrayNonEmpty(more)) return false;
  if (Predicate.isTagged(node, "Symbol"))
    return HashSet.has(LARGE, node.text) && !HashSet.has(INTEGRALS, node.text);
  if (Predicate.isTagged(node, "Operator")) return HashSet.has(STACKING_FUNCTIONS, node.name);
  return Predicate.isTagged(node, "Accent") && /^(?:over|under)brace$/.test(node.mark);
};
