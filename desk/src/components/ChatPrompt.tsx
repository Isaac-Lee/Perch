import { useLayoutEffect, useRef, useState } from "react";
import type { ChatPrompt as Prompt } from "../lib/chatSession";
import { enterAction } from "../lib/composer";
import { splitChoice } from "../lib/choice";
import { allSettled, loadDraft, NO_ANSWER, pickChoice, saveDraft, shownAnswer, toggleSkip, typeAnswer, wireAnswers, type Answer, type Answers, type Draft } from "../lib/clarify";

const LABEL: Record<string, string> = { once: "한 번 허용", session: "이 세션 동안 허용", always: "항상 허용", deny: "거부" };

export default function ChatPrompt({ prompt, onApproval, onClarify }: { prompt: Prompt; onApproval: (choice: string) => void; onClarify: (answers: Answers) => void }) {
  const [sent, setSent] = useState(false); // one answer per prompt; the card disappears when settled
  const answer = (fn: () => void) => { if (!sent) { setSent(true); fn(); } };

  if (prompt.kind === "approval") {
    const firstAllow = prompt.choices.find((c) => c !== "deny");
    return (
      <div className="chat-prompt">
        <div className="chat-prompt-title">승인 필요</div>
        {prompt.description && <div className="chat-prompt-text">{prompt.description}</div>}
        {prompt.command && <pre className="chat-tool-result">{prompt.command}</pre>}
        <div className="chat-prompt-actions">
          {prompt.choices.map((c) => (
            <button key={c} className={c === firstAllow ? "btn primary" : c === "deny" ? "btn danger" : "btn"} disabled={sent} onClick={() => answer(() => onApproval(c))}>{LABEL[c] ?? c}</button>
          ))}
        </div>
      </div>
    );
  }
  return <ClarifyCard prompt={prompt} onClarify={onClarify} />;
}

const isEnter = (e: React.KeyboardEvent) => enterAction({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode }) === "send";

// Nothing is sent until 답변 완료 (one question) or 확인 on the review screen (several).
function ClarifyCard({ prompt, onClarify }: { prompt: Prompt; onClarify: (answers: Answers) => void }) {
  const qs = prompt.questions ?? [];
  const [draft, setDraft] = useState(() => loadDraft(prompt.promptId));
  const [sentFor, setSentFor] = useState<Prompt | null>(null); // a reconnect snapshot brings a new prompt object, which unlocks a send that failed
  const sent = sentFor === prompt;
  const head = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const moved = useRef(false); // only a move inside the card takes focus, never the card appearing
  const many = qs.length > 1;
  const q = qs[draft.index];
  const a = draft.answers[q.qid] ?? NO_ANSWER;
  const ready = allSettled(qs, draft.answers);

  const update = (next: Draft) => { saveDraft(prompt.promptId, next); setDraft(next); };
  const set = (answer: Answer) => update({ ...draft, answers: { ...draft.answers, [q.qid]: answer } });
  const go = (index: number, review = false) => { moved.current = true; update({ ...draft, index, review }); };
  const send = () => { if (!sent && ready) { setSentFor(prompt); onClarify(wireAnswers(qs, draft.answers)); } };
  const finish = () => (many ? go(draft.index, true) : send());
  const advance = () => { if (!many) send(); else if (draft.index < qs.length - 1) go(draft.index + 1); else if (ready) finish(); };

  useLayoutEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    (draft.review || q.choices.length ? head : input).current?.focus();
  }, [draft.index, draft.review]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    // a held Enter must not run through questions, review and send
    <div className="chat-prompt" onKeyDownCapture={(e) => { if (e.key === "Enter" && e.repeat) { e.preventDefault(); e.stopPropagation(); } }}>
      <div className="chat-prompt-title">질문</div>
      {draft.review ? (
        <>
          <div ref={head} tabIndex={-1} className="chat-prompt-text">보내기 전에 답을 확인하세요</div>
          <div className="chat-prompt-options">
            {qs.map((x, i) => (
              <button key={x.qid} className="chat-prompt-option" disabled={sent} onClick={() => go(i)}>
                <span className="chat-prompt-option-label">{i + 1}. {x.question}</span>
                <span className="chat-prompt-option-detail">{shownAnswer(draft.answers[x.qid])}</span>
              </button>
            ))}
          </div>
          <div className="chat-prompt-actions chat-prompt-nav">
            <button className="btn" disabled={sent} onClick={() => go(draft.index)}>돌아가기</button>
            <button className="btn primary chat-prompt-end" disabled={sent || !ready} onClick={send}>확인</button>
          </div>
        </>
      ) : (
        <>
          <div ref={head} tabIndex={-1} id={`q-${prompt.promptId}`} className="chat-prompt-text">
            {many && <span className="chat-prompt-pos">{draft.index + 1}/{qs.length}</span>}
            {q.question}
          </div>
          {q.choices.length > 0 && (
            <div key={q.qid} className="chat-prompt-options">
              {q.choices.map((c, i) => { const [label, detail] = splitChoice(c), on = a.picked.includes(c); return (
                <button key={c} className="chat-prompt-option" disabled={sent} aria-pressed={on} onClick={() => set(pickChoice(q, a, c))}
                  onKeyDown={(e) => { if (on && isEnter(e)) { e.preventDefault(); advance(); } }}>
                  <span className="chat-prompt-option-label">{i + 1}. {label}</span>
                  {detail && <span className="chat-prompt-option-detail">{detail}</span>}
                </button>
              ); })}
            </div>
          )}
          <div className="chat-prompt-actions">
            <input
              ref={input} className="chat-prompt-input" value={a.text} disabled={sent} placeholder={many ? "직접 입력 — Enter로 다음" : "직접 입력 — Enter로 답하기"}
              aria-label="직접 입력" aria-describedby={`q-${prompt.promptId}`}
              onChange={(e) => set(typeAnswer(q, a, e.target.value))}
              onKeyDown={(e) => { if (isEnter(e)) { e.preventDefault(); advance(); } }}
            />
          </div>
          <div className="chat-prompt-actions chat-prompt-nav">
            {many && <button className="btn" disabled={sent || draft.index === 0} onClick={() => go(draft.index - 1)}>이전</button>}
            {many && <button className="btn" disabled={sent || draft.index === qs.length - 1} onClick={() => go(draft.index + 1)}>다음</button>}
            <button className="btn chat-prompt-end" disabled={sent} aria-pressed={a.skipped} onClick={() => set(toggleSkip(a))}>건너뛰기</button>
            <button className="btn primary" disabled={sent || !ready} onClick={finish}>답변 완료</button>
          </div>
        </>
      )}
    </div>
  );
}
