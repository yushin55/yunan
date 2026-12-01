import { Fragment, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { ClassSnapshot, IntroStep, Participant, Room, Rounds, Snapshot, TranscriptLine } from "../../types/game";
import { END_CONFIRM, KIND_LABEL, PHASE_SHORT } from "../game/phases";
import { usePhaseTimer } from "../game/usePhaseTimer";
import { useFloor } from "../discussion/floor";
import { turnsOfKind } from "../teacher/ParticipationBoard";
import { KIND_TITLE, SPEECH_KINDS as KINDS, StudentLines } from "../teacher/StudentRecords";
import RoomCode from "../room/RoomCode";
import type { RoomApi } from "../room/useRoom";

const CONNECTED_MS = 100_000;
const INTRO_STEPS: { step: IntroStep; label: string }[] = [
  { step: "waiting", label: "대기" },
  { step: "briefing", label: "이슈 브리핑" },
  { step: "rules", label: "게임 규칙" },
];

export type ClassResults = NonNullable<ClassSnapshot["results"]>;
export type ClassStudent = Participant & { group: number; kinds: Record<(typeof KINDS)[number], number>; lines: TranscriptLine[] };
export type ClassGroups = Record<number, { room: Room; participants: Participant[]; rounds: Rounds; offset: number }>;

/** Everyone in every group, most points first. */
export function rankStudents(groups: ClassGroups): ClassStudent[] {
  return Object.entries(groups)
    .flatMap(([index, { participants, rounds }]) =>
      participants.map((p) => ({ ...p, group: Number(index), kinds: Object.fromEntries(KINDS.map((k) => [k, turnsOfKind(rounds, p.uid, k)])) as ClassStudent["kinds"], lines: rounds.transcript.filter((l) => l.uid === p.uid) })),
    )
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
  rooms,
  everyone,
  busy,
  error,
  results,
  onAll,
  intro = true,
  video,
  note,
  top,
  footer,
  children,
}: {
  eyebrow: string;
  title: string;
  code?: string;
  groupNames: string[];
  /** Every group's room, as far as they have loaded. */
  rooms: Room[];
  everyone: ClassStudent[];
  busy: boolean;
  error: string;
  results: ClassResults | null;
  onAll: (action: string, extra?: Record<string, unknown>) => void;
  /** The pre-game video steps; a practice class has none to send. */
  intro?: boolean;
  /** The video playing for every waiting group, with the teacher's controls. */
  video?: ReactNode;
  note: ReactNode;
  top?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const total = everyone.length;
  const [opened, setOpened] = useState("");
  const lobby = rooms.filter((r) => r.phase === "lobby");
  const unfinished = rooms.some((r) => r.phase !== "ended");
  // One button plays the videos in order for every waiting group at once, from wherever the last of them
  // is. From picking roles on the groups go by themselves.
  const steps = lobby.filter((r) => r.intro?.step !== "roles").map((r) => INTRO_STEPS.findIndex((s) => s.step === (r.intro?.step ?? "waiting")));
  const nextIntro = intro && steps.length > 0 ? INTRO_STEPS[Math.min(...steps) + 1] : undefined;
  // Groups nobody joined have nobody to wait for.
  const people = (r: Room) => everyone.filter((p) => p.group === r.group?.index);
  const joined = lobby.filter((r) => people(r).length > 0);
  const notReady = joined.filter((r) => r.intro?.step === "waiting" && !people(r).every((p) => p.ready));
  const endAll = () => {
    if (confirm(`모든 모둠을 끝내요. ${END_CONFIRM}`)) onAll("end");
  };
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
        <div className="class-board-row">
          {nextIntro && (
            <button className="button primary" data-testid={`class-intro-${nextIntro.step}`} disabled={busy || joined.length === 0 || notReady.length > 0} onClick={() => onAll("intro", { step: nextIntro.step })}>
              {nextIntro.label} 영상 모두 틀기
            </button>
          )}
          <button className="button danger" data-testid="class-end" disabled={busy || !unfinished} onClick={endAll}>
            모두 강제 종료
          </button>
        </div>
        {nextIntro && (
          <p className={notReady.length ? "class-board-waiting" : "muted small"} data-testid="class-ready" aria-live="polite">
            {joined.length === 0
              ? "학생이 들어오면 모둠별 준비 상태가 보여요."
              : notReady.length > 0
                ? `준비가 안 된 모둠: ${notReady.map((r) => `${groupNames[r.group!.index]} (${people(r).filter((p) => p.ready).length}/${people(r).length})`).join(" · ")}`
                : "모든 모둠이 준비됐어요."}
          </p>
        )}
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
        <h2>학생별 발언과 점수</h2>
        <p className="muted small">이름을 누르면 그 학생이 한 말이 보여요. 질문·답변 1번에 1점(질문이 아니거나 주제와 무관한 질문은 0점), 결과 공개 때 전환자를 맞히면 4점, 전환자가 가장 많은 표를 받지 않으면 4점이에요.</p>
        {total === 0 ? (
          <p className="muted empty">아직 들어온 학생이 없어요.</p>
        ) : (
          <div className="roster-scroll">
          <table className="roster">
            <thead>
              <tr>
                <th scope="col" className="num">순위</th>
                <th scope="col">학생</th>
                <th scope="col">모둠</th>
                <th scope="col" className="num">발언</th>
                {KINDS.map((k) => (
                  <th key={k} scope="col" className="num">{KIND_TITLE[k]}</th>
                ))}
                <th scope="col" className="num">점수</th>
              </tr>
            </thead>
            <tbody>
              {everyone.map((p, i) => (
                <Fragment key={`${p.group}-${p.uid}`}>
                <tr>
                  <td className="num">{i + 1}</td>
                  <th scope="row">
                    <button className="text-button" data-testid="class-student" aria-expanded={opened === `${p.group}-${p.uid}`} onClick={() => setOpened((cur) => (cur === `${p.group}-${p.uid}` ? "" : `${p.group}-${p.uid}`))}>
                      {p.nickname}
                    </button>
                  </th>
                  <td>{groupNames[p.group]}</td>
                  <td className="num">{p.spoke ?? 0}번</td>
                  {KINDS.map((k) => (
                    <td key={k} className="num" data-testid={`class-${k}`}>{p.kinds[k]}</td>
                  ))}
                  <td className="num">
                    <strong>{p.points ?? 0}</strong>
                  </td>
                </tr>
                {opened === `${p.group}-${p.uid}` && (
                  <tr className="class-student-lines">
                    <td colSpan={5 + KINDS.length}>
                      <StudentLines lines={p.lines} />
                    </td>
                  </tr>
                )}
                </Fragment>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </section>
      {video}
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
  const waiting = lobby && room.intro?.step === "waiting";
  const here = participants.filter((p) => p.ready);
  const groupReady = waiting && participants.length > 0 && here.length === participants.length;
  const timed = !lobby && room.phase !== "reveal" && room.phase !== "ended";
  const start = () => {
    if (participants.length >= room.minStudents || confirm(`${name}: 학생이 ${participants.length}명뿐이에요. 그래도 지금 시작할까요?`)) void action("start");
  };
  const end = () => {
    if (room.phase === "reveal" || confirm(`${name}: ${END_CONFIRM}`)) void action("end");
  };
  return (
    <article className={`panel group-card phase-${room.phase}${floor ? " live" : ""}${groupReady ? " ready" : ""}`} data-testid="group-card" data-phase={room.phase}>
      <header className="group-card-head">
        <h3>{name}</h3>
        <span className="phase-pill">
          <strong>{PHASE_SHORT[room.phase]}</strong>
        </span>
        {waiting && participants.length > 0 && (
          <span className={`ready-chip${groupReady ? " on" : ""}`} data-testid="group-ready">
            {groupReady ? "준비 완료" : `준비 ${here.length}/${participants.length}`}
          </span>
        )}
        {timer.label && <span className={`bar-timer${timer.paused ? " paused" : ""}`}>{timer.paused ? "멈춤 " : ""}{timer.label}</span>}
        <span className="bar-spacer" />
        <span className={`net ${online ? "on" : "off"}`}>{online ? "연결됨" : "끊김"}</span>
      </header>
      <dl className="group-card-stats">
        <div>
          <dt>학생</dt>
          <dd data-testid="group-count">
            {participants.length}/{room.maxStudents}명{lobby && !waiting && ` · 역할 고름 ${ready}`}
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
        ) : waiting && participants.length > 0 && !groupReady ? (
          `준비 전: ${participants.filter((p) => !p.ready).map((p) => p.nickname).join(", ")}`
        ) : lobby ? (
          participants.length < room.minStudents ? `${room.minStudents - participants.length}명 더 필요해요` : !waiting && ready < participants.length ? `${participants.length - ready}명이 역할을 고르는 중` : waiting ? "영상을 기다리고 있어요" : "곧 시작해요"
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
        {/* A real group starts by itself once everyone has picked; a practice group of computer players has nobody to wait for. */}
        {lobby && alwaysOnline && (
          <button className="button ghost small" data-testid="group-start" disabled={busy || participants.length === 0 || ready < participants.length} onClick={start}>
            이 모둠 시작
          </button>
        )}
        {room.phase !== "ended" && (
          <button className="button danger small" data-testid="group-end" disabled={busy} onClick={end}>
            종료
          </button>
        )}
      </footer>
    </article>
  );
}
