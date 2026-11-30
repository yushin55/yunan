import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../lib/api";
import type { ClassSnapshot, Participant } from "../types/game";
import { ClassBoardLayout, GroupCardBody, GroupCardPending, rankStudents, type ClassResults } from "../features/class/ClassBoard";
import { useRoom } from "../features/room/useRoom";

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
  const [people, setPeople] = useState<Record<number, Participant[]>>({});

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

  const report = useCallback((index: number, list: Participant[]) => setPeople((cur) => (cur[index] === list ? cur : { ...cur, [index]: list })), []);
  const everyone = useMemo(() => rankStudents(people), [people]);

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
      everyone={everyone}
      busy={busy}
      error={error}
      results={results}
      onAll={(action, extra) => void send(action, extra)}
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
        <GroupCard key={group.roomId} roomId={group.roomId} name={group.name} index={group.index} onPeople={report} />
      ))}
    </ClassBoardLayout>
  );
}

/** One group at a glance. It follows its own room, which also keeps that group's clock moving. */
function GroupCard({ roomId, name, index, onPeople }: { roomId: string; name: string; index: number; onPeople: (index: number, people: Participant[]) => void }) {
  const live = useRoom(roomId);
  const { state, action, busy, offset, online, error } = live;
  const participants = state?.participants;
  useEffect(() => {
    if (participants) onPeople(index, participants);
  }, [participants, index, onPeople]);
  if (!state) return <GroupCardPending name={name} message={live.status === "loading" ? "연결하는 중…" : live.error || "불러오지 못했어요."} />;
  return <GroupCardBody name={name} state={state} action={action} busy={busy} offset={offset} online={online} error={error} openTo={`/room/${roomId}`} />;
}
