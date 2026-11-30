import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowRight, History, Shuffle } from "lucide-react";
import { api } from "../lib/api";
import type { ClassSnapshot } from "../types/game";
import PastDebates from "../features/teacher/PastDebates";
import { CaptureChoice } from "../features/teacher/LobbySettings";
import TopicPicker from "../features/topics/TopicPicker";
import { useTopics } from "../features/topics/useTopics";

// Role check and voting are kept short. Each statement gets a full minute, questions about the event
// seven minutes, and before the vote three minutes of last reasoning. The teacher can change them in the lobby.
const QUICK_PHASES = { role: 20, statement: 60, event: 420, deduce: 180, vote: 20 };
const GROUP_CHOICES = [1, 2, 3, 4, 5, 6, 7, 8];
// Six to eight in a group: the fewest groups that seat everyone.
const SUGGEST: [number, number][] = [
  [20, 3],
  [24, 3],
  [25, 4],
  [30, 4],
  [32, 4],
  [36, 5],
];

export default function TeacherNewPage() {
  const { catalog, error: loadError } = useTopics();
  const [topicId, setTopicId] = useState<string | null>(null);
  const [random, setRandom] = useState(false);
  const [switchers, setSwitchers] = useState<1 | 2>(1);
  // 1: one game room, as before. 2 or more: a class with that many groups, each its own game.
  const [groups, setGroups] = useState(1);
  const [capture, setCapture] = useState<"voice" | "typed">("voice");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const navigate = useNavigate();

  const create = async () => {
    setBusy(true);
    setError("");
    try {
      const body = { ...(random ? { randomTopic: true } : { topicId }), switcherCount: switchers, phaseSeconds: QUICK_PHASES, capture };
      if (groups > 1) {
        const made = await api<ClassSnapshot>("/api/classes", { ...body, groups });
        navigate(`/class/${made.class.classId}`);
      } else {
        const snapshot = await api("/api/rooms", body);
        navigate(`/room/${snapshot.room.roomId}`);
      }
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <main className="setup">
      <Link to="/teacher/history" className="button ghost small history-shortcut">
        <History size={15} /> 진행된 토론
      </Link>
      <span className="eyebrow">선생님 · 게임 방 만들기</span>
      <h1>오늘 수업의 주제를 골라 주세요</h1>
      <p className="muted">whose side가 미리 검토한 사회 문제 6개 중에서 고르거나, 무작위로 정할 수 있어요. 방을 연 뒤 대기실에서도 바꿀 수 있어요.</p>
      {loadError && <p className="error-box">{loadError}</p>}
      {!catalog && !loadError && (
        <p className="page-loading">
          <span className="spinner" /> 주제를 불러오는 중이에요.
        </p>
      )}
      {catalog && (
        <>
          <TopicPicker
            topics={catalog.topics}
            selected={random ? null : topicId}
            randomSelected={random}
            onSelect={(id) => {
              setTopicId(id);
              setRandom(false);
            }}
            onRandom={() => {
              setRandom(true);
              setTopicId(null);
            }}
            disabled={busy}
          />
          {random && (
            <p className="banner ok">
              <Shuffle size={16} aria-hidden /> 방을 만들 때 6개 주제 중 하나가 무작위로 정해져요.
            </p>
          )}
          <fieldset className="inline-field">
            <legend>전환자 수</legend>
            <div className="segmented">
              {([1, 2] as const).map((n) => (
                <label key={n} className={switchers === n ? "active" : ""}>
                  <input type="radio" name="switchers" checked={switchers === n} onChange={() => setSwitchers(n)} /> {n}명
                </label>
              ))}
            </div>
            <small className="muted">처음에는 1명을 추천해요. 단계별 시간은 대기실에서 바꿀 수 있어요.</small>
          </fieldset>
          <fieldset className="inline-field" data-testid="group-count">
            <legend>모둠 수</legend>
            <div className="segmented">
              {GROUP_CHOICES.map((n) => (
                <label key={n} className={groups === n ? "active" : ""}>
                  <input type="radio" name="groups" checked={groups === n} onChange={() => setGroups(n)} /> {n === 1 ? "한 모둠" : `${n}모둠`}
                </label>
              ))}
            </div>
            <small className="muted">
              {groups === 1
                ? `학생 ${catalog.config.minStudents}~${catalog.config.maxStudents}명이 한 게임을 해요.`
                : `학생 ${groups * catalog.config.minStudents}~${groups * catalog.config.maxStudents}명이 ${groups}개 모둠으로 나뉘어 동시에 해요. 학생은 수업 코드 하나로 들어와 모둠을 고르거나 자동으로 배정돼요. 모둠마다 시간·마이크·발언 기록이 따로예요.`}
            </small>
          </fieldset>
          {groups > 1 && <p className="muted small">학생 수로 고르기: {SUGGEST.map(([n, g]) => `${n}명 → ${g}모둠`).join(" · ")}</p>}
          <CaptureChoice value={capture} onChange={setCapture} />
          {error && (
            <p className="error-box" role="alert">
              {error}
            </p>
          )}
          <button className="button primary large" data-testid="create-room" disabled={busy || (!topicId && !random)} onClick={create}>
            {busy ? "방을 만드는 중…" : groups > 1 ? `${groups}모둠 수업 만들기` : "게임 방 만들기"} <ArrowRight size={18} />
          </button>
        </>
      )}
      <PastDebates />
    </main>
  );
}
