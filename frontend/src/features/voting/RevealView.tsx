import { VenetianMask } from "lucide-react";
import type { Participant, Reveal, Topic } from "../../types/game";
import { roleName } from "../roles/roleName";
import BlockAvatar, { lookOf } from "./BlockAvatar";

/** The class's result, said from the detectives' side. A tie names nobody, so nobody was found. */
const OUTCOME: Record<Reveal["outcome"], { text: string; win: boolean }> = {
  found: { text: "전환자를 찾았어요!", win: true },
  partial: { text: "전환자를 한 명만 찾았어요", win: true },
  missed: { text: "전환자를 못 찾았어요", win: false },
  tie: { text: "전환자를 못 찾았어요", win: false },
  no_votes: { text: "투표한 사람이 없어요", win: false },
};

/** My own result: a switcher hid or was found out; everyone else found them or not. */
export function headline(reveal: Reveal, myUid?: string) {
  if (myUid && reveal.switchers.some((s) => s.uid === myUid)) {
    const caught = reveal.topVoted.includes(myUid);
    return caught ? { text: "정체가 밝혀졌어요", win: false } : { text: "정체를 끝까지 숨겼어요!", win: true };
  }
  return OUTCOME[reveal.outcome];
}

function Headline({ reveal, myUid }: { reveal: Reveal; myUid?: string }) {
  const { text, win } = headline(reveal, myUid);
  return (
    <p className={`reveal-headline ${win ? "win" : "lose"}`} data-testid="reveal-headline">
      {text}
    </p>
  );
}

/** Shows who the switchers were and the votes. Preferences and who voted for whom are never shown. */
export default function RevealView({ reveal, participants, topic, myUid, compact = false }: { reveal: Reveal; participants: Participant[]; topic: Topic; myUid?: string; compact?: boolean }) {
  const name = (uid: string) => participants.find((p) => p.uid === uid)?.nickname ?? "나간 참가자";
  return (
    <div className={`reveal${compact ? " compact" : ""}`} data-testid="reveal">
      <Headline reveal={reveal} myUid={myUid} />
      <div className="reveal-hero">
        <span className="eyebrow">전환자</span>
        <div className="reveal-switchers">
          {reveal.switchers.map((sw) => {
            const caught = reveal.topVoted.includes(sw.uid);
            return (
              <figure key={sw.uid} className={`reveal-switcher ${caught ? "caught" : "escaped"}`} data-testid="reveal-switcher">
                <BlockAvatar {...lookOf(participants, sw.uid, myUid)} mood={caught ? "slump" : "cheer"} />
                <figcaption>
                  <strong className="reveal-role">{roleName(topic, sw.roleId)}</strong>
                  <span>{sw.uid === myUid ? "나" : name(sw.uid)}</span>
                  <em>{caught ? "정체가 밝혀졌어요" : "정체를 숨겼어요"}</em>
                </figcaption>
              </figure>
            );
          })}
        </div>
      </div>
      <h3>득표 결과</h3>
      <Tally reveal={reveal} participants={participants} />
      <ScoreTable participants={participants} myUid={myUid} />
    </div>
  );
}

/**
 * The last thing on the result: everyone's score. One point per question and per answer, 4 for each
 * switcher named in the vote, 4 for a switcher who did not get the most votes. Games saved before
 * scoring have no `score` and show no table.
 */
export function ScoreTable({ participants, myUid, voted = true }: { participants: Participant[]; myUid?: string; /** False when the game ended before the result: the vote earns nothing. */ voted?: boolean }) {
  const rows = participants.filter((p) => p.score).sort((a, b) => (b.points ?? 0) - (a.points ?? 0) || a.seat - b.seat);
  if (!rows.length) return null;
  return (
    <section className="score-table" data-testid="score-table">
      <h3>최종 점수</h3>
      <table>
        <thead>
          <tr>
            <th scope="col" className="num">순위</th>
            <th scope="col">이름</th>
            <th scope="col" className="num">질문</th>
            <th scope="col" className="num">답변</th>
            {voted && <th scope="col" className="num">전환자 추리</th>}
            {voted && <th scope="col" className="num">정체 숨기기</th>}
            <th scope="col" className="num">합계</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => {
            const s = p.score!;
            const rank = rows.findIndex((q) => (q.points ?? 0) === (p.points ?? 0)) + 1;
            return (
              <tr key={p.uid} className={p.uid === myUid ? "mine" : ""} data-testid="score-row">
                <td className="num">{rank}</td>
                <th scope="row">{p.uid === myUid ? `${p.nickname} (나)` : p.nickname}</th>
                <td className="num">{s.question}</td>
                <td className="num">{s.answer}</td>
                {voted && <td className="num">{s.guess}</td>}
                {voted && <td className="num">{s.hide || "-"}</td>}
                <td className="num total">{p.points ?? 0}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="muted small">질문·답변 1번에 1점{voted && " · 전환자를 맞히면 4점 · 전환자가 가장 많은 표를 받지 않으면 4점"}</p>
    </section>
  );
}

/** The teacher ended the game before the result: no identities, no votes, only the questions and answers. */
export function EndedEarly({ participants, myUid }: { participants: Participant[]; myUid?: string }) {
  return (
    <div className="reveal" data-testid="ended-early">
      <p>선생님이 게임을 중간에 마쳤어요. 정체와 투표 결과는 공개하지 않고, 질문과 답변 점수만 반영했어요.</p>
      <ScoreTable participants={participants} myUid={myUid} voted={false} />
    </div>
  );
}

function Tally({ reveal, participants }: { reveal: Reveal; participants: Participant[] }) {
  const name = (uid: string) => participants.find((p) => p.uid === uid)?.nickname ?? "나간 참가자";
  const max = Math.max(1, ...reveal.tally.map((t) => t.votes));
  const switcherIds = new Set(reveal.switchers.map((s) => s.uid));
  return (
    <ul className="tally">
      {reveal.tally.map((row) => (
        <li key={row.uid} className={switcherIds.has(row.uid) ? "is-switcher" : ""}>
          <span className="who">
            {name(row.uid)}
            {switcherIds.has(row.uid) && <em>전환자</em>}
          </span>
          <span className="bar">
            <i style={{ width: `${(row.votes / max) * 100}%` }} />
          </span>
          <span className="votes">{row.votes}표</span>
        </li>
      ))}
    </ul>
  );
}

/** For the teacher and the classroom screen: who the switcher was and the votes, nothing more. */
export function RevealSummary({ reveal, participants, topic }: { reveal: Reveal; participants: Participant[]; topic: Topic }) {
  const name = (uid: string) => participants.find((p) => p.uid === uid)?.nickname ?? "나간 참가자";
  return (
    <div className="reveal-summary" data-testid="reveal">
      <Headline reveal={reveal} />
      <p className="reveal-summary-who">
        <VenetianMask size={20} aria-hidden /> 전환자:{" "}
        {reveal.switchers.map((s, i) => (
          <span key={s.uid} className="reveal-summary-person">
            {i > 0 && ", "}
            <strong>{roleName(topic, s.roleId)}</strong>
            <small>{name(s.uid)}</small>
          </span>
        ))}
      </p>
      <Tally reveal={reveal} participants={participants} />
      <ScoreTable participants={participants} />
    </div>
  );
}
