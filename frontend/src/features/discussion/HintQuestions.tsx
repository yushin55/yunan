import { useState } from "react";
import { Lightbulb, Sparkles } from "lucide-react";
import Sheet from "../../components/Sheet";
import type { Me } from "../../types/game";

/**
 * At the top of the questions panel in the event phase: suggested questions for a student who does
 * not know what to ask. Opening them is asked twice, because a question that just asks one of them
 * earns no points (the server judges each question, and the teacher sees how many there were).
 * Their own questions, or a suggestion built on with their own thought, still earn points.
 */
export default function HintQuestions({ me, busy, onOpen }: { me: Me; busy: boolean; onOpen: () => Promise<unknown> }) {
  const [asking, setAsking] = useState(false);
  const [loading, setLoading] = useState(false);
  const hints = me.hints;
  const opened = me.hintAt != null;

  const open = async () => {
    setAsking(false);
    setLoading(true);
    try {
      await onOpen();
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className={`hint-box${opened ? " opened" : ""}`} data-testid="hint-box">
      {!opened ? (
        <button type="button" className="hint-open" data-testid="hint-open" disabled={busy || loading} onClick={() => setAsking(true)}>
          <Lightbulb size={16} aria-hidden />
          <span>
            나의 추천 질문 보기 <small>(포인트 없음)</small>
          </span>
        </button>
      ) : (
        <>
          <p className="hint-head">
            <Sparkles size={15} aria-hidden /> 나의 추천 질문 {hints?.source === "example" && <small>· 주제 예시</small>}
          </p>
          {hints?.questions.length ? (
            <ol className="hint-list" data-testid="hint-list">
              {hints.questions.map((q) => (
                <li key={q}>{q}</li>
              ))}
            </ol>
          ) : (
            <p className="hint-loading" role="status">
              <span className="spinner" aria-hidden /> AI가 내 역할에 맞는 질문을 고르는 중이에요
            </p>
          )}
          <p className="hint-note">추천 질문을 그대로 하면 포인트가 오르지 않아요. 내 생각을 더하거나 직접 만든 질문은 점수를 받아요.</p>
        </>
      )}
      {loading && !opened && (
        <p className="hint-loading" role="status">
          <span className="spinner" aria-hidden /> AI가 내 역할에 맞는 질문을 고르는 중이에요
        </p>
      )}
      {asking && (
        <Sheet title="추천 질문 보기" onClose={() => setAsking(false)} className="hint-confirm">
          <div className="hint-confirm-body" data-testid="hint-confirm">
            <p className="hint-confirm-q">
              추천 질문으로 질문하면 <strong>포인트를 얻을 수 없어요.</strong>
              <br />
              그래도 볼 건가요?
            </p>
            <p className="muted small">추천 질문과 거의 같은 질문은 0점이에요. 추천 질문에 내 생각을 더하거나 내가 직접 만든 질문은 그대로 점수를 받아요. 선생님 화면에는 추천 질문을 활용한 질문 횟수가 따로 표시돼요.</p>
            <div className="hint-confirm-actions">
              <button type="button" className="button secondary" onClick={() => setAsking(false)} autoFocus>
                아니요, 내가 생각해 볼게요
              </button>
              <button type="button" className="button primary" data-testid="hint-confirm-yes" onClick={() => void open()}>
                네, 그래도 볼래요
              </button>
            </div>
          </div>
        </Sheet>
      )}
    </section>
  );
}
