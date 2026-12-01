import type { Participant, Rounds, Topic, TranscriptLine } from "../../types/game";
import { KIND_LABEL, PHASE_SHORT } from "../game/phases";
import { roleName } from "../roles/roleName";
import { turnsOfKind } from "./ParticipationBoard";

export const SPEECH_KINDS = ["statement", "question", "answer", "opinion"] as const;
export const KIND_TITLE: Record<(typeof SPEECH_KINDS)[number], string> = { statement: "발표", question: "질문", answer: "답변", opinion: "의견" };

/** Everything one student said, in order. */
export function StudentLines({ lines }: { lines: TranscriptLine[] }) {
  if (!lines.length) return <p className="muted small">기록된 발언이 없어요.</p>;
  return (
    <ol className="student-lines">
      {lines.map((l) => (
        <li key={l.id}>
          <span className="muted small">
            {PHASE_SHORT[l.phase]}
            {l.kind !== "statement" && ` · ${KIND_LABEL[l.kind]}`}
            {l.asked === false && " (점수 없음)"}
          </span>
          <p>{l.text}</p>
        </li>
      ))}
    </ol>
  );
}

/** Each student at a glance, with what they said one press away: how often they spoke, and their points. */
export default function StudentRecords({ participants, rounds, topic }: { participants: Participant[]; rounds: Rounds; topic: Topic }) {
  const people = [...participants].sort((a, b) => a.seat - b.seat);
  return (
    <section className="panel student-records" data-testid="student-records">
      <h3>학생별 발언 기록</h3>
      <p className="muted small">이름을 누르면 그 학생이 한 말이 모두 보여요.</p>
      {people.map((p) => {
        const lines = rounds.transcript.filter((l) => l.uid === p.uid);
        return (
          <details key={p.uid} data-testid="student-record">
            <summary>
              <strong>{p.nickname}</strong>
              <span className="muted small">{roleName(topic, p.roleId)}</span>
              <span className="student-counts">
                {SPEECH_KINDS.map((k) => (
                  <span key={k}>
                    {KIND_TITLE[k]} <b>{turnsOfKind(rounds, p.uid, k)}</b>
                  </span>
                ))}
                <span className="student-points">
                  점수 <b>{p.points ?? 0}</b>
                </span>
              </span>
            </summary>
            <StudentLines lines={lines} />
          </details>
        );
      })}
    </section>
  );
}
