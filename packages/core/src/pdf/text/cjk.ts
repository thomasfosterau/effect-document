/**
 * Chinese and Japanese text, which is written without spaces between words:
 * where the writer may end a line in it, and where the reader joins lines
 * again without one.
 */

const CJK =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\u30fb\u30fc\uff00-\uffef]/u;
const ENDS_IN_CJK = new RegExp(`${CJK.source}$`, "u");
const STARTS_WITH_CJK = new RegExp(`^${CJK.source}`, "u");

/** Whether text has any Chinese or Japanese characters. */
export const hasCjk = (text: string): boolean => CJK.test(text);

/** Whether both texts are Chinese or Japanese where they meet, so that no space is meant between them. */
export const meetUnspaced = (before: string, after: string): boolean =>
  ENDS_IN_CJK.test(before) && STARTS_WITH_CJK.test(after);

/** Closing punctuation, small kana and iteration marks: they don't start a line. */
const NEVER_FIRST =
  /^[、。，．・：；！？）］｝」』】〕〉》〗〙〛ー々ゝゞヽヾぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ％]/u;
/** Opening punctuation: it doesn't end one. */
const NEVER_LAST = /[（［｛「『【〔〈《〖〘〚＄￥]$/u;

/** Whether a line may end where two texts meet with no space. */
export const mayBreakBetween = (before: string, after: string): boolean =>
  meetUnspaced(before, after) && !NEVER_FIRST.test(after) && !NEVER_LAST.test(before);
