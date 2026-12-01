import { Link, useParams } from "react-router-dom";
import SummaryBoard from "../features/discussion/SummaryBoard";
import { PHASE_ORDER } from "../features/game/phases";
import { roleName } from "../features/roles/roleName";
import { GameSummary } from "../features/teacher/ParticipationBoard";
import { MemoList } from "../features/teacher/PhaseMemo";
import StudentRecords from "../features/teacher/StudentRecords";
import TeacherReport from "../features/teacher/TeacherReport";
import { loadDebate } from "../features/teacher/teacherStorage";
import { useTeacherStorage } from "../features/teacher/useTeacherStorage";
import RevealView, { EndedEarly } from "../features/voting/RevealView";
import { fmtDay, fmtTime, OUTCOME_SHORT } from "./DebateHistoryPage";

/** A finished debate from the signed-in teacher's private records. */
export default function DebateResultPage() {
  const { key = "" } = useParams();
  const [d] = useTeacherStorage(key, loadDebate);
  if (!d)
    return (
      <main className="page-loading">
        <p>내 계정에서 이 토론 기록을 찾을 수 없어요. 삭제되었거나 다른 선생님의 기록일 수 있어요.</p>
        <Link to="/teacher/history" className="button primary">
          진행된 토론 목록
        </Link>
      </main>
    );
  const outcome = d.reveal ? OUTCOME_SHORT[d.reveal.outcome] : null;
  const switchers = new Set(d.reveal?.switchers.map((s) => s.uid));
  const notes = PHASE_ORDER.filter((p) => d.notes[p]?.length);
  return (
    <main className="teacher-room history-result" data-testid="history-result">
      <header className="teacher-top">
        <Link to="/teacher/history" className="button ghost small">
          진행된 토론 목록
        </Link>
        <span className="tag">지난 토론 결과</span>
        <span className="topic-chip" title={d.topic.title}>
          {d.topic.title}
        </span>
        {d.group && <span className="group-chip">{d.group.name}</span>}
        {!d.practice && (
          <span className="code-chip">
            {d.group ? "수업 코드" : "방 코드"} <strong>{d.group?.classCode ?? d.roomCode}</strong>
          </span>
        )}
        {d.practice && (
          <span className="practice-tag">연습</span>
        )}
      </header>

      <div className="teacher-grid">
        <div className="teacher-main">
          <section className="history-head">
            <span className="eyebrow">
              {fmtDay(d.endedAt)} · {fmtTime(d.createdAt) === fmtTime(d.endedAt) ? fmtTime(d.endedAt) : `${fmtTime(d.createdAt)}~${fmtTime(d.endedAt)}`}
            </span>
            <h1>{d.topic.shortTitle}</h1>
            <p className="muted">
              {d.participants.length}명 참여 · 발언 {d.transcript.length}개{outcome ? ` · ${outcome.label}` : ""}
            </p>
          </section>

          {d.reveal ? (
            <section className="panel result-panel">
              <h3>결과</h3>
              <RevealView reveal={d.reveal} participants={d.participants} topic={d.topic} />
            </section>
          ) : (
            <section className="panel result-panel">
              <h3>결과</h3>
              <EndedEarly participants={d.participants} />
            </section>
          )}

          <StudentRecords participants={d.participants} rounds={{ transcript: d.transcript }} topic={d.topic} />
          {d.summary ? <SummaryBoard summary={d.summary} topic={d.topic} /> : <p className="muted small">AI 토론 정리는 만들어지지 않았어요. 학생별 발언 기록은 그대로 볼 수 있어요.</p>}
          <TeacherReport topic={d.topic} participants={d.participants} transcript={d.transcript} moderation={d.moderation} notes={d.notes} at={d.endedAt} editKey={d.key} roomId={d.practice ? undefined : (d.roomId ?? d.key.split("-")[0])} />
        </div>

        <aside className="history-side">
          <section className="panel">
            <h3>참가자와 역할</h3>
            <ul className="history-roster">
              {d.participants.map((p) => (
                <li key={p.uid}>
                  <strong>{p.nickname}</strong>
                  <span className="muted small">{roleName(d.topic, p.roleId) || "역할 없음"}</span>
                  {switchers.has(p.uid) && <span className="pill warn">전환자</span>}
                </li>
              ))}
            </ul>
          </section>
          <GameSummary participants={d.participants} rounds={{ transcript: d.transcript, reveal: d.reveal }} />
          <section className="panel">
            <h3>단계별 메모</h3>
            {notes.length ? (
              notes.map((p) => <MemoList key={p} entries={d.notes[p]!} participants={d.participants} phase={p} />)
            ) : (
              <p className="muted small">이 토론에 남긴 메모가 없어요.</p>
            )}
          </section>
        </aside>
      </div>
    </main>
  );
}
