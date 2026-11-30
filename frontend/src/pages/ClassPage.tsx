import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../lib/api";
import type { ClassSnapshot } from "../types/game";
import { ClassBoardLayout, GroupCardBody, GroupCardPending, rankStudents, type ClassGroups, type ClassResults } from "../features/class/ClassBoard";
import { introRun } from "../features/briefing/intro";
import { useAutoSummary } from "../features/discussion/useAutoSummary";
import { IntroPlayer } from "../features/teacher/IntroControl";
import { useRoom } from "../features/room/useRoom";
import { usePhaseNotes } from "../features/teacher/PhaseMemo";
import { gameKey } from "../features/teacher/teacherStorage";
import { useSaveDebate } from "../features/teacher/useSaveDebate";

/**
 * The teacher's screen for a class with several groups. Every group is its own game: its own clock,
 * microphone, record and points. This page follows all of them at once (each card listens to its own
 * room), sends the same control to every group, and opens any group's full teacher screen.
 */
export default function ClassPage() {
  const { classId = "" } = useParams();
  const [data, setData] = useState<ClassSnapshot | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<ClassResults | null>(null);
  const [groups, setGroups] = useState<ClassGroups>({});

  useEffect(() => {
    let alive = true;
    api<ClassSnapshot>(`/api/classes/${classId}`)
      .then((body) => alive && setData(body))
      .catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [classId]);

  const send = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    setError("");
    try {
      const body = await api<ClassSnapshot>(`/api/classes/${classId}/action`, { action, ...extra });
      setData(body);
      setResults(body.results ?? null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const report = useCallback((index: number, group: ClassGroups[number]) => setGroups((cur) => ({ ...cur, [index]: group })), []);
  const everyone = useMemo(() => rankStudents(groups), [groups]);
  const videoPanel = useRef<HTMLElement>(null);
  // The videos: every waiting group is at the same spot, so the teacher's player follows the first of them
  // and each move goes to all.
  const waiting = Object.values(groups).find((g) => g.room.phase === "lobby" && g.room.intro);
  const intro = waiting?.room.intro;
  const [rulesEnded, setRulesEnded] = useState("");
  const moves = useRef<{ queue: Promise<unknown>; latest: number }>({ queue: Promise.resolve(), latest: 0 });
  const moveIntro = (at: number, paused: boolean) => {
    // One request at a time, and only the latest of any that piled up, so the class ends where the teacher did.
    const id = ++moves.current.latest;
    const step = intro?.step;
    moves.current.queue = moves.current.queue.then(() =>
      id === moves.current.latest ? api(`/api/classes/${classId}/action`, { action: "intro", step, at, paused }).catch((e) => setError((e as Error).message)) : null,
    );
  };
  const playing = intro && (intro.step === "briefing" || (intro.step === "rules" && rulesEnded !== introRun(intro)));
  // It sits under the students' table: bring it into view when a video starts.
  useEffect(() => {
    if (playing) videoPanel.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [playing, intro?.step]);

  if (!data)
    return (
      <main className="page-loading">
        {error ? <p className="error-box">{error}</p> : <><span className="spinner" /> 수업을 불러오는 중이에요.</>}
      </main>
    );

  const record = data.class;
  return (
    <ClassBoardLayout
      eyebrow={`여러 모둠 수업 · ${record.groups.length}모둠`}
      title={record.title}
      code={record.code}
      groupNames={record.groups.map((g) => g.name)}
      rooms={Object.values(groups).map((g) => g.room)}
      everyone={everyone}
      busy={busy}
      error={error}
      results={results}
      onAll={(action, extra) => void send(action, extra)}
      video={
        waiting && intro && (playing || intro.step === "waiting") && (
          <section className="panel class-video" data-testid="class-video" ref={videoPanel}>
            <h2>시작 전 영상{playing && ` · ${intro.step === "briefing" ? "이슈 브리핑" : "게임 규칙"}`}</h2>
            {playing ? (
              <IntroPlayer intro={intro} room={waiting.room} offset={waiting.offset} onMove={moveIntro} onRules={() => void send("intro", { step: "rules" })} onRulesEnd={() => setRulesEnded(introRun(intro))} />
            ) : (
              <p className="muted">모든 모둠이 준비되면 위의 ‘이슈 브리핑 영상 모두 틀기’를 눌러 주세요. 영상이 여기에서 학생 화면과 함께 나와요.</p>
            )}
          </section>
        )
      }
      note={
        <>
          학생 {everyone.length}명 접속 · 모둠마다 시간·마이크·발언 기록이 따로 흘러가요. 모둠 카드의 <strong>열기</strong>로 그 모둠의 진행 화면에 들어갈 수 있어요.
        </>
      }
      footer={
        <p className="muted small">
          <Link to="/teacher/new">새 수업 만들기</Link>
        </p>
      }
    >
      {record.groups.map((group) => (
        <GroupCard key={group.roomId} roomId={group.roomId} name={group.name} index={group.index} onGroup={report} />
      ))}
    </ClassBoardLayout>
  );
}

/** One group at a glance. It follows its own room, which also keeps that group's clock moving. */
function GroupCard({ roomId, name, index, onGroup }: { roomId: string; name: string; index: number; onGroup: (index: number, group: ClassGroups[number]) => void }) {
  const live = useRoom(roomId);
  const { state, action, busy, offset, online, error } = live;
  const { notes } = usePhaseNotes(state ? gameKey(roomId, state.room.createdAt) : roomId);
  useSaveDebate(state, notes);
  // No teacher's room screen is open for this group: once it is over, its summary is made from here.
  const finished = state?.room.phase === "reveal" || state?.room.phase === "ended";
  useAutoSummary(finished ? state.rounds.transcript : [], () => live.quiet("summary"));
  useEffect(() => {
    if (state) onGroup(index, { room: state.room, participants: state.participants, rounds: state.rounds, offset });
  }, [state, offset, index, onGroup]);
  if (!state) return <GroupCardPending name={name} message={live.status === "loading" ? "연결하는 중…" : live.error || "불러오지 못했어요."} />;
  return <GroupCardBody name={name} state={state} action={action} busy={busy} offset={offset} online={online} error={error} openTo={`/room/${roomId}`} />;
}
