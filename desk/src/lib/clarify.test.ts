import { describe, expect, it } from "vitest";
import { allSettled, dropDraft, eventAnswer, loadDraft, NO_ANSWER, pickChoice, saveDraft, shownAnswer, toggleSkip, typeAnswer, wireAnswer, wireAnswers } from "./clarify";

const one = { qid: "1", question: "A?", choices: ["x (Recommended)", "y"], multiSelect: false };
const many = { qid: "2", question: "B?", choices: ["x (Recommended)", "y"], multiSelect: true };

describe("clarify drafts", () => {
  it("single select: pick replaces, typing and picking clear each other", () => {
    let a = pickChoice(one, pickChoice(one, NO_ANSWER, "y"), "x (Recommended)");
    expect(wireAnswer(one, a)).toBe("x (Recommended)");
    a = typeAnswer(one, a, " z ");
    expect(a.picked).toEqual([]);
    expect(wireAnswer(one, a)).toBe("z");
    expect(pickChoice(one, a, "y").text).toBe("");
  });

  it("multi select: toggles, typed text is added", () => {
    let a = pickChoice(many, pickChoice(many, NO_ANSWER, "x (Recommended)"), "y");
    a = typeAnswer(many, pickChoice(many, a, "y"), "z");
    expect(wireAnswer(many, a)).toBe('["x","z"]');
    expect(shownAnswer(a)).toBe("x, z");
  });

  it("skip clears the answer, answering clears skip", () => {
    const s = toggleSkip(pickChoice(one, NO_ANSWER, "y"));
    expect(wireAnswer(one, s)).toBeNull();
    expect(shownAnswer(s)).toBe("건너뜀");
    expect(pickChoice(one, s, "y").skipped).toBe(false);
    expect(typeAnswer(many, s, "t").skipped).toBe(false);
    expect(toggleSkip(s)).toEqual(NO_ANSWER);
  });

  it("settled and wire forms", () => {
    const answers = { "1": toggleSkip(NO_ANSWER) };
    expect(allSettled([one, many], answers)).toBe(false);
    const all = { ...answers, "2": typeAnswer(many, NO_ANSWER, "t") };
    expect(allSettled([one, many], all)).toBe(true);
    expect(wireAnswers([one, many], all)).toEqual({ "1": null, "2": '["t"]' });
    expect(eventAnswer([one], { "1": null })).toBe("");
    expect(eventAnswer([one, many], { "1": null, "2": '["t"]' })).toBe('A?\n건너뜀\n\nB?\n["t"]');
  });

  it("keeps a draft per prompt until dropped", () => {
    saveDraft("p", { answers: {}, index: 1, review: false });
    expect(loadDraft("p").index).toBe(1);
    dropDraft("p");
    expect(loadDraft("p").index).toBe(0);
  });
});
