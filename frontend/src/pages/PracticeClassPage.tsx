import { useMemo, useState } from "react";
import { ClassBoardLayout, GroupCardBody, rankStudents, type ClassResults } from "../features/class/ClassBoard";
import { useAutoSummary } from "../features/discussion/useAutoSummary";
import { PHASE_ORDER, PHASE_SHORT } from "../features/game/phases";
import { allReady, useAutoStart } from "../features/game/useAutoStart";
import type { usePracticeClass } from "../features/practice/usePracticeClass";
import StudentRoomPage from "./StudentRoomPage";
import TeacherRoomPage from "./TeacherRoomPage";

type View = "board" | "student" | `teacher-${number}`;
const VIEW_KEY = "bridge.practice.classView";

export function rememberClassView(view: View) {
  try {
    sessionStorage.setItem(VIEW_KEY, view);
  } catch {
    /* Switching still works when browser storage is unavailable. */
  }
}

function storedView(): View {
  try {
    const value = sessionStorage.getItem(VIEW_KEY);
    return value === "student" || value?.startsWith("teacher-") ? (value as View) : "board";
  } catch {
    return "board";
  }
}

/**
 * A practice class: the screen a teacher has for several groups, offline. The player sits in their own
 * group (with five computer players) and the other groups are all computer players. From the board the
 * player follows every group, sends a control to all of them, and opens any group's teacher screen;
 * in their own group they can also play as a student.
 */
export default function PracticeClassPage({ practice, onRestart }: { practice: ReturnType<typeof usePracticeClass>; onRestart: () => void }) {
  const { klass, apiFor, actAll } = practice;
  const [view, selectView] = useState<View>(storedView);
  const [results, setResults] = useState<ClassResults | null>(null);
  const setView = (next: View) => {
    selectView(next);
    rememberClassView(next);
  };
  const mine = klass?.mine ?? 0;
  const myApi = apiFor(mine, false);
  const myRoom = myApi?.state?.room;
  // No teacher keeps the summary fresh while the player is on the student screen.
  useAutoSummary(myApi?.state?.rounds.transcript ?? [], () => myApi?.quiet("summary") ?? Promise.resolve());
  // As in a real class, a group starts once everyone in it has picked. The other groups are computer
  // players only (ready from the start), so they start with the player's group unless started earlier.
  const startIn = useAutoStart(allReady(myRoom, myApi?.state?.participants), () => setResults(actAll("start")));
  const everyone = useMemo(() => rankStudents(Object.fromEntries((klass?.groups ?? []).map((g, i) => [i, { ...g.state.snapshot, offset: 0 }]))), [klass]);
  if (!klass || !myApi) return null;

  const restart = () => {
    const done = klass.groups.every((g) => g.state.snapshot.room.phase === "ended");
    if (done || confirm("지금 연습 수업을 그만두고 처음부터 다시 할까요?")) onRestart();
  };
  const groupIndex = view.startsWith("teacher-") ? Number(view.slice("teacher-".length)) : null;

  if (view === "board" || (groupIndex !== null && !klass.groups[groupIndex])) {
    return (
      <ClassBoardLayout
        eyebrow={`혼자 연습하기 · ${klass.groups.length}모둠 수업`}
        title={klass.title}
        groupNames={klass.groups.map((g) => g.name)}
        rooms={klass.groups.map((g) => g.state.snapshot.room)}
        everyone={everyone}
        busy={false}
        error=""
        results={results}
        intro={false}
        onAll={(action) => setResults(actAll(action))}
        note={
          <>
            {klass.groups[mine].name}에는 나와 컴퓨터 연습 상대 5명이, 다른 모둠에는 컴퓨터 6명이 앉아 있어요. 모둠마다 시간·마이크·발언 기록이 따로 흘러가요. 다른 모둠은 내 모둠이 시작할 때 함께 시작하고, 먼저 시작하려면 <strong>이 모둠 시작</strong>을 누르세요. 진행은 이 브라우저에만 저장돼요.
          </>
        }
        top={
          <nav className="class-board-practice" aria-label="연습 진행">
            <span className="practice-tag">연습</span>
            <button className="button secondary small" data-testid="practice-class-student" onClick={() => setView("student")}>
              {klass.groups[mine].name} 학생 화면으로
            </button>
            <span className="bar-spacer" />
            <button className="button ghost small" data-testid="practice-class-restart" onClick={restart}>
              처음부터 다시
            </button>
          </nav>
        }
      >
        {klass.groups.map((g, i) => {
          const api = apiFor(i, true)!;
          return (
            <GroupCardBody
              key={g.name}
              name={g.name}
              state={api.state!}
              action={api.action}
              busy={false}
              offset={0}
              online
              alwaysOnline
              error={api.error}
              onOpen={() => setView(`teacher-${i}`)}
              extra={i === mine ? <p className="muted small" data-testid="group-mine">내가 들어간 모둠</p> : null}
            />
          );
        })}
      </ClassBoardLayout>
    );
  }

  const shown = groupIndex ?? mine;
  const room = apiFor(shown, false)!.state!.room;
  const next = PHASE_ORDER[PHASE_ORDER.indexOf(room.phase) + 1];
  const student = view === "student";
  const controls = (
    <>
      <span className="practice-tag" title="함께하는 사람은 모두 컴퓨터 연습 상대예요. 선생님 대신 내가 진행해요.">
        연습
      </span>
      <button className="button ghost small" data-testid="back-to-class" onClick={() => setView("board")}>
        모든 모둠 보기
      </button>
      {shown === mine && (
        <button className="button secondary small" data-testid="practice-view-toggle" onClick={() => setView(student ? `teacher-${mine}` : "student")}>
          {student ? "선생님 화면 보기" : "학생 화면으로"}
        </button>
      )}
      {student && room.phase !== "lobby" && room.phase !== "reveal" && room.phase !== "ended" && (
        <button className="button secondary small" data-testid="practice-next" onClick={() => void myApi.action("next", { phaseVersion: room.phaseVersion })}>
          {room.turn ? "다음 차례" : `다음: ${PHASE_SHORT[next]}`}
        </button>
      )}
      {student && room.phase === "reveal" && (
        <button className="button secondary small" onClick={() => void myApi.action("next")}>
          게임 종료
        </button>
      )}
      <button className="button ghost small" onClick={restart}>
        처음부터 다시
      </button>
    </>
  );
  // The teacher's screen counts down only in the group that is starting by itself.
  if (!student) return <TeacherRoomPage key={shown} api={apiFor(shown, true)!} practice barControls={controls} startIn={shown === mine ? startIn : null} />;
  return <StudentRoomPage api={myApi} barControls={controls} micEngine="browser" allowTyping startIn={startIn} />;
}
