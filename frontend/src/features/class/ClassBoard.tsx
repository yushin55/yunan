import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import type { ClassSnapshot, IntroStep, Participant, Snapshot } from "../../types/game";
import { KIND_LABEL, PHASE_SHORT } from "../game/phases";
import { usePhaseTimer } from "../game/usePhaseTimer";
import { useFloor } from "../discussion/floor";
import RoomCode from "../room/RoomCode";
import type { RoomApi } from "../room/useRoom";

const CONNECTED_MS = 100_000;
const INTRO_STEPS: { step: IntroStep; label: string }[] = [
  { step: "waiting", label: "대기" },
  { step: "briefing", label: "이슈 브리핑" },
  { step: "rules", label: "게임 규칙" },
  { step: "roles", label: "역할 고르기" },
];

export type ClassResults = NonNullable<ClassSnapshot["results"]>;
export type ClassStudent = Participant & { group: number };

/** Everyone in every group, most points first. */
export function rankStudents(groups: Record<number, Participant[]>): ClassStudent[] {
  return Object.entries(groups)
    .flatMap(([index, list]) => list.map((p) => ({ ...p, group: Number(index) })))
    .sort((a, b) => (b.points ?? 0) - (a.points ?? 0) || (b.spoke ?? 0) - (a.spoke ?? 0) || a.nickname.localeCompare(b.nickname, "ko"));
}

/**
 * The teacher's screen for a class with several groups: the controls for every group at once, a card
 * per group (`children`) and everyone's speaking points. A real class and a practice class share it.
 */
export function ClassBoardLayout({
  eyebrow,
  title,
  code,
  groupNames,
  everyone,
  busy,
  error,
  results,
  onAll,
  intro = true,
  note,
  top,
  footer,
  children,
}: {
  eyebrow: string;
  title: string;
  code?: string;
  groupNames: string[];
  everyone: ClassStudent[];
  busy: boolean;
  error: string;
  results: ClassResults | null;
  onAll: (action: string, extra?: Record<string, unknown>) => void;
  /** The pre-game video steps; a practice class has none to send. */
  intro?: boolean;
  note: ReactNode;
  top?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const total = everyone.length;
  return (
    <main className="class-board" data-testid="class-board">
      {top}
      <header className="class-board-top">
        <div>
          <span className="eyebrow">{eyebrow}</span>
          <h1>{title}</h1>
          <p className="muted small">{note}</p>
        </div>
        {code && <RoomCode code={code} label="수업 코드" />}
      </header>

      <section className="panel class-board-controls" aria-label="모든 모둠 한꺼번에">
        <h2>모든 모둠 한꺼번에</h2>
        {intro && (
          <div className="class-board-row">
            <span className="muted small">시작 전 영상</span>
            {INTRO_STEPS.map(({ step, label }) => (
              <button key={step} className="button ghost small" data-testid={`class-intro-${step}`} disabled={busy} onClick={() => onAll("intro", { step })}>
                {label}
              </button>
            ))}
          </div>
        )}
        <div className="class-board-row">
          <button className="button primary" data-testid="class-start" disabled={busy} onClick={() => onAll("start")}>
            준비된 모둠 모두 시작
          </button>
          <button className="button ghost" data-testid="class-pause" disabled={busy} onClick={() => onAll("pause")}>
            모두 일시정지
          </button>
          <button className="button ghost" data-testid="class-resume" disabled={busy} onClick={() => onAll("resume")}>
            모두 재개
          </button>
          <button className="button ghost" data-testid="class-end" disabled={busy} onClick={() => onAll("end")}>
            결과 나온 모둠 종료
          </button>
        </div>
        {error && (
          <p className="error-box" role="alert">
            {error}
          </p>
        )}
        {results && (
          <ul className="class-board-results" data-testid="class-results" aria-live="polite">
            {results.length === 0 && <li className="muted">해당하는 모둠이 없어요.</li>}
            {results.map((r) => (
              <li key={r.index} className={r.ok ? "ok" : "fail"}>
                <strong>{r.name}</strong> {r.ok ? "적용됨" : r.error}
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="class-board-grid">{children}</div>

      <section className="panel class-board-points" data-testid="class-points">
        <h2>점수</h2>
        <p className="muted small">질문과 답변이 기록될 때마다 1점씩(마이크를 한 번 켜고 말할 때마다), 결과 공개 때 전환자를 맞히면 4점, 전환자가 가장 많은 표를 받지 않으면 4점이 더해져요. 표현 점검에 걸린 말은 선생님이 공개해야 들어가고, 지운 말은 빠져요.</p>
        {total === 0 ? (
          <p className="muted empty">아직 들어온 학생이 없어요.</p>
        ) : (
          <table className="roster">
            <thead>
              <tr>
                <th scope="col" className="num">순위</th>
                <th scope="col">학생</th>
                <th scope="col">모둠</th>
                <th scope="col" className="num">발언</th>
                <th scope="col" className="num">점수</th>
              </tr>
            </thead>
            <tbody>
              {everyone.map((p, i) => (
                <tr key={`${p.group}-${p.uid}`}>
                  <td className="num">{i + 1}</td>
                  <th scope="row">{p.nickname}</th>
                  <td>{groupNames[p.group]}</td>
                  <td className="num">{p.spoke ?? 0}번</td>
                  <td className="num">
                    <strong>{p.points ?? 0}</strong>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {footer}
    </main>
  );
}

/** A group card before its room has loaded. */
export function GroupCardPending({ name, message }: { name: string; message: string }) {
  return (
    <article className="panel group-card" data-testid="group-card">
      <h3>{name}</h3>
      <p className="muted small">{message}</p>
    </article>
  );
}

/**
 * One group at a glance: phase, clock, who has the microphone, points, and its own controls.
 * `openTo` links to the group's teacher screen (a real class); `onOpen` switches to it (practice).
 */
export function GroupCardBody({
  name,
  state,
  action,
  busy,
  offset,
  online,
  error,
  openTo,
  onOpen,
  alwaysOnline = false,
  extra,
}: {
  name: string;
  state: Snapshot;
  action: RoomApi["action"];
  busy: boolean;
  offset: number;
  online: boolean;
  error: string;
  openTo?: string;
  onOpen?: () => void;
  /** Practice: computer players are always there. */
  alwaysOnline?: boolean;
  extra?: ReactNode;
}) {
  const { room, participants, host } = state;
  const timer = usePhaseTimer(room, offset);
  const { floor, seconds } = useFloor(room, offset);
  const now = Date.now() + offset;
  const speaker = participants.find((p) => p.uid === (floor?.uid ?? (room.turn?.stage !== "qa" ? room.turn?.uid : undefined)));
  const connected = alwaysOnline ? participants.length : participants.filter((p) => now - p.connectedAt < CONNECTED_MS).length;
  const ready = participants.filter((p) => p.prefsDone).length;
  const toReview = host?.moderation.filter((e) => e.status === "flagged" || e.status === "pending_review").length ?? 0;
  const points = participants.reduce((sum, p) => sum + (p.points ?? 0), 0);
  const top = [...participants].sort((a, b) => (b.points ?? 0) - (a.points ?? 0)).slice(0, 3).filter((p) => (p.points ?? 0) > 0);
  const lobby = room.phase === "lobby";
  const timed = !lobby && room.phase !== "reveal" && room.phase !== "ended";
  return (
    <article className={`panel group-card phase-${room.phase}${floor ? " live" : ""}`} data-testid="group-card" data-phase={room.phase}>
      <header className="group-card-head">
        <h3>{name}</h3>
        <span className="phase-pill">
          <strong>{PHASE_SHORT[room.phase]}</strong>
        </span>
        {timer.label && <span className={`bar-timer${timer.paused ? " paused" : ""}`}>{timer.paused ? "멈춤 " : ""}{timer.label}</span>}
        <span className="bar-spacer" />
        <span className={`net ${online ? "on" : "off"}`}>{online ? "연결됨" : "끊김"}</span>
      </header>
      <dl className="group-card-stats">
        <div>
          <dt>학생</dt>
          <dd data-testid="group-count">
            {participants.length}/{room.maxStudents}명{lobby && ` · 역할 고름 ${ready}`}
          </dd>
        </div>
        <div>
          <dt>접속</dt>
          <dd>{connected}명</dd>
        </div>
        <div>
          <dt>점수</dt>
          <dd data-testid="group-points">{points}</dd>
        </div>
      </dl>
      <p className="group-card-now" aria-live="polite">
        {floor && speaker ? (
          <>
            <strong>{speaker.nickname}</strong> {KIND_LABEL[floor.kind]} 중 · {seconds}초
          </>
        ) : speaker ? (
          <>
            <strong>{speaker.nickname}</strong> 차례 · 마이크 대기
          </>
        ) : lobby ? (
          participants.length < room.minStudents ? `${room.minStudents - participants.length}명 더 필요해요` : ready < participants.length ? `${participants.length - ready}명이 역할을 고르는 중` : "시작할 수 있어요"
        ) : (
          <span className="muted">지금 말하는 사람 없음</span>
        )}
      </p>
      {top.length > 0 && <p className="muted small group-card-top">많이 말한 학생: {top.map((p) => `${p.nickname} ${p.points}`).join(" · ")}</p>}
      {toReview > 0 && <p className="teacher-attention">확인할 발언 {toReview}</p>}
      {room.settings.capture === "typed" && <p className="muted small">글로 남기기 모드</p>}
      {extra}
      {error && <p className="error-box small">{error}</p>}
      <footer className="group-card-actions">
        {openTo ? (
          <Link className="button secondary small" to={openTo} data-testid="group-open">
            열기
          </Link>
        ) : (
          <button className="button secondary small" data-testid="group-open" onClick={onOpen}>
            열기
          </button>
        )}
        {timed &&
          (room.paused ? (
            <button className="button ghost small" disabled={busy} onClick={() => void action("resume")}>
              재개
            </button>
          ) : (
            <button className="button ghost small" disabled={busy} onClick={() => void action("pause")}>
              일시정지
            </button>
          ))}
        {timed && (
          <button className="button ghost small" disabled={busy} onClick={() => void action("next", { phaseVersion: room.phaseVersion })}>
            다음
          </button>
        )}
        {lobby && (
          <button className="button ghost small" data-testid="group-start" disabled={busy} onClick={() => void action("start")}>
            이 모둠 시작
          </button>
        )}
      </footer>
    </article>
  );
}
