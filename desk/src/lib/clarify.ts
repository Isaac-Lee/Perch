// Answers of a clarify card, held locally until the user sends them.
import { splitChoice, stripRecommended } from "./choice";

export interface ClarifyQuestion { qid: string; question: string; choices: string[]; multiSelect: boolean }
export interface Answer { picked: string[]; text: string; skipped: boolean }
export interface Draft { answers: Record<string, Answer>; index: number; review: boolean }
/** By qid: the wire value of each answer, null = skipped. */
export type Answers = Record<string, string | null>;

export const NO_ANSWER: Answer = { picked: [], text: "", skipped: false };

// Memory only, so closing and reopening the chat view keeps what was picked.
const drafts = new Map<string, Draft>();
export const loadDraft = (promptId: string): Draft => drafts.get(promptId) ?? { answers: {}, index: 0, review: false };
export const saveDraft = (promptId: string, d: Draft) => { drafts.set(promptId, d); };
export const dropDraft = (promptId: string) => { drafts.delete(promptId); };

export const pickChoice = (q: ClarifyQuestion, a: Answer, c: string): Answer =>
  q.multiSelect
    ? { ...a, skipped: false, picked: a.picked.includes(c) ? a.picked.filter((x) => x !== c) : [...a.picked, c] }
    : { picked: [c], text: "", skipped: false };
export const typeAnswer = (q: ClarifyQuestion, a: Answer, text: string): Answer => ({ picked: q.multiSelect ? a.picked : [], text, skipped: false });
export const toggleSkip = (a: Answer): Answer => (a.skipped ? NO_ANSWER : { ...NO_ANSWER, skipped: true });

export const isSettled = (a: Answer = NO_ANSWER) => a.skipped || a.picked.length > 0 || !!a.text.trim();
export const allSettled = (qs: ClarifyQuestion[], answers: Draft["answers"]) => qs.every((q) => isSettled(answers[q.qid]));

export function wireAnswer(q: ClarifyQuestion, a: Answer = NO_ANSWER): string | null {
  if (a.skipped || !isSettled(a)) return null;
  const text = a.text.trim();
  if (!q.multiSelect) return text || a.picked[0];
  return JSON.stringify([...a.picked.map(stripRecommended), ...(text ? [text] : [])]);
}
export const wireAnswers = (qs: ClarifyQuestion[], answers: Draft["answers"]): Answers => Object.fromEntries(qs.map((q) => [q.qid, wireAnswer(q, answers[q.qid])]));

/** The answer as the review screen shows it. */
export function shownAnswer(a: Answer = NO_ANSWER): string {
  if (a.skipped) return "건너뜀";
  return [...a.picked.map((c) => stripRecommended(splitChoice(c)[0])), ...(a.text.trim() ? [a.text.trim()] : [])].join(", ");
}

/** The single `answer` string of clarify.respond: empty = skipped; several questions become readable question/answer pairs. */
export function eventAnswer(qs: ClarifyQuestion[], answers: Answers): string {
  if (qs.length === 1) return answers[qs[0].qid] ?? "";
  if (qs.every((q) => answers[q.qid] == null)) return "";
  return qs.map((q) => `${q.question}\n${answers[q.qid] ?? "건너뜀"}`).join("\n\n");
}
