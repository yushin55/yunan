import { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import RoleAvatar from "../features/roles/RoleAvatar";
import { ArrowRight, BookOpen, Check, EyeOff, Maximize2, Minimize2, Search, VenetianMask, X } from "lucide-react";
import EventCard from "../components/EventCard";
import GameBar from "../components/GameBar";
import PhaseGuide from "../features/game/PhaseGuide";
import HintQuestions from "../features/discussion/HintQuestions";
import PauseOverlay from "../components/PauseOverlay";
import PhaseBanner from "../components/PhaseBanner";
import RoleCard from "../components/RoleCard";
import Sheet from "../components/Sheet";
import IssueBriefing from "../features/briefing/IssueBriefing";
import RulesVideo from "../features/briefing/RulesVideo";
import { introElapsed, introKey } from "../features/briefing/intro";
import { MemoPad, QuestionList, StatementList } from "../features/discussion/DiscussionNotes";
import { useFloor } from "../features/discussion/floor";
import MicControls from "../features/discussion/MicControls";
import MicPrep from "../features/discussion/MicPrep";
import type { SpeechEngine } from "../features/discussion/useSpeechCapture";
import { eventFor, RULES, SPEAKING, STUDENT_TODO } from "../features/game/phases";
import TableView from "../features/game/TableView";
import { allReady, StartCountdown, useAutoStart } from "../features/game/useAutoStart";
import type { TableCard } from "../features/game/CardStrip";
import PreferencePicker from "../features/roles/PreferencePicker";
import { IdentityBanner } from "../features/roles/SecretRole";
import type { RoomApi } from "../features/room/useRoom";
import ProfileEdit from "../features/room/ProfileEdit";
import RevealView, { EndedEarly } from "../features/voting/RevealView";
import VotePanel, { togglePick } from "../features/voting/VotePanel";
import { roleName } from "../features/roles/roleName";
import type { EventCard as Event, Me, Participant, Reveal, Role, Room, Rounds } from "../types/game";
import { useAiHost, type AiHost } from "../features/host/useAiHost";

/** Where a practice player is before the game (0 briefing, 1 rules, 2 roles), for the classroom screen. */
export const lobbyStepKey = (room: Room) => `bridge.lobbyStep.${room.roomId}.${room.createdAt}`;

function stored(key: string, fallback: boolean) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value === "on";
  } catch {
    return fallback;
  }
}

/** Cards in my own hand before the statements: my two picks in the lobby, then my role and who I am. */
function ownHand(room: Room, me: Me): TableCard[] | undefined {
  if (room.phase === "lobby" && me.preferences)
    return [me.preferences.first, me.preferences.second].map((id, i) => {
      const role = room.topic.roles.find((r) => r.id === id);
      return { uid: `pick${i}`, order: i + 1, name: role?.name ?? "", role: `${i + 1}순위`, text: role?.goal ?? "", state: "done" };
    });
  // While roles are checked the role card pop-up already shows both cards; none under the table.
  if (room.phase === "role") return [];
  return undefined;
}

/**
 * `barControls` sit inside the game bar (practice mode puts its next-step buttons there) and
 * `startIn` is practice's start countdown. Practice has no server, so it hears through the
 * browser's own recognition (`micEngine`) and can fall back to typing (`allowTyping`).
 */
export default function StudentRoomPage({ api, startIn, barControls, micEngine = "server", allowTyping }: { api: RoomApi; startIn?: number | null; barControls?: React.ReactNode; micEngine?: SpeechEngine; allowTyping?: boolean }) {
  const { state, action, busy, error, offset, online } = api;
  const { room, participants, rounds } = state!;
  const me = state!.me!;
  const [roleOpen, setRoleOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  // The person picked at the table, to turn and look at them.
  const [focus, setFocus] = useState("");
  const [votePicked, setVotePicked] = useState<string[]>([]);
  const [show3d, setShow3d] = useState(() => stored("bridge.table3d", true));
  const [memoOpen, setMemoOpen] = useState(true);
  const [voteCardsOpen, setVoteCardsOpen] = useState(false);
  const self = participants.find((p) => p.uid === me.uid);
  const myRole = room.topic.roles.find((r) => r.id === me.roleId);
  const others = participants.filter((p) => p.uid !== me.uid);
  const phase = room.phase;
  // A role switcher plays without the event card: theirs is soaked in water and cannot be read.
  const { event, wet } = eventFor(state!);
  const secretStillHidden = phase !== "reveal" && phase !== "ended";
  // At the 3D table the table fills the screen and everything else floats over it.
  const fullStage = show3d;
  // In a real room the server starts the game; this only shows the same countdown.
  const ownCount = useAutoStart(startIn === undefined && allReady(room, participants));
  const countdown = startIn === undefined ? ownCount : startIn;
  const count = room.settings.switcherCount;
  // After a reload my pick comes back from the vote the server has.
  const picked = votePicked.length ? votePicked : (me.vote ?? []);
  const pointAt = phase === "vote" ? picked.at(-1) : undefined;
  // The camera follows each speaker during the statements; during questions it stays put.
  const talking = phase === "statement" && room.turn?.stage !== "qa" ? room.turn?.uid : undefined;
  const autoFocus = talking !== me.uid ? talking : undefined;
  // The AI moderator across the table: says what comes next, and in question time a tap adds 10 seconds.
  const aiHost = useAiHost({
    room,
    participants,
    selfUid: me.uid,
    offset,
    onAddTime: () => action("add-time"),
    micLive: room.floor?.uid === me.uid,
  });
  const tableHost = { ...aiHost, voice: true };
  // A new speaker (or a new section) clears whoever I had zoomed in on.
  useEffect(() => setFocus(""), [talking, phase]);
  // What went wrong in one phase says nothing about the next.
  const { setError } = api;
  useEffect(() => setError(""), [phase]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pointing at someone picks them, and every full pick goes in as my vote right away. The server
  // keeps the latest one until time runs out.
  const pick = (uid: string) => {
    if (room.paused) return;
    const next = togglePick(picked, uid, count);
    setVotePicked(next);
    // Folding the cards keeps the pointing hand in view.
    setVoteCardsOpen(false);
    if (next.length === count) void action("vote", { targets: next });
  };
  const selectAtTable = (uid: string) => {
    if (phase === "vote") return pick(uid);
    setFocus((current) => (current === uid ? "" : uid));
  };
  const toggle3d = () =>
    setShow3d((value) => {
      try {
        localStorage.setItem("bridge.table3d", value ? "off" : "on");
      } catch {
        /* ignore */
      }
      return !value;
    });

  // Big things in the middle of the table: my role, the result.
  const center = (
    <>
      {phase === "role" && myRole && <RoleZoom me={me} role={myRole} roles={room.topic.roles} confirmed={Boolean(self?.submitted.includes("role"))} disabled={busy || room.paused} onConfirm={() => void action("confirm-role")} />}
      {(phase === "ended" || (phase === "reveal" && rounds.reveal)) && <ResultPopup key={phase} reveal={rounds.reveal} participants={participants} room={room} me={me} />}
      {phase === "lobby" && <LobbyFlow key={`${room.topicId}.${room.createdAt}`} room={room} me={me} participants={participants} busy={busy} offset={offset} bare onPrefs={(first, second) => void action("preferences", { first, second })} onReady={(ready) => void action("ready", { ready })} />}
    </>
  );
  // Small things at the side: the microphone, the questions, my memo, the vote.
  const side = (
    <>
      {fullStage && error && (
        <p className="error-box" role="alert">
          {error}
        </p>
      )}
      {!show3d && phase !== "lobby" && <HostStrip host={aiHost} />}
      {SPEAKING.includes(phase) && <MicPopup room={room} me={me} api={api} micEngine={micEngine} allowTyping={allowTyping} />}
      {!show3d && event && SPEAKING.includes(phase) && <EventCard key={phase} event={event} wet={wet} collapsible defaultOpen={phase === "event"} />}
      {(phase === "event" || phase === "deduce" || (phase === "statement" && room.turn?.stage === "qa")) && <QuestionsPopup rounds={rounds} participants={participants} me={me} room={room} offset={offset} busy={busy} onHint={() => action("hint")} />}
      {!show3d && SPEAKING.includes(phase) && (
        <details className="panel float-pop" open={phase === "statement"}>
          <summary>입장 발표 정리</summary>
          <StatementList room={room} participants={participants} rounds={rounds} myUid={me.uid} />
        </details>
      )}
      {phase === "vote" && (
        <section className="panel float-pop vote-pop">
          <VotePanel atTable={show3d} candidates={others} count={count} myVote={me.vote} picked={picked} onPick={pick} disabled={room.paused} />
          {show3d && (
            <button className="button secondary full vote-cards-toggle" type="button" aria-expanded={voteCardsOpen} onClick={() => setVoteCardsOpen((open) => !open)}>
              {voteCardsOpen ? <X size={17} aria-hidden /> : <BookOpen size={17} aria-hidden />}
              {voteCardsOpen ? "카드 접기" : "발언 카드 보기"}
            </button>
          )}
        </section>
      )}
      {/* From the role card to the result: the same memo the whole game, open unless closed. */}
      {phase !== "lobby" && (
        <details className="panel float-pop memo-pop" open={memoOpen} onToggle={(e) => setMemoOpen(e.currentTarget.open)}>
          <summary>내 메모</summary>
          <MemoPad key={room.roomId} room={room} />
        </details>
      )}
    </>
  );

  return (
    <main className={`student-room${fullStage ? " full-stage" : ""}`}>
      <GameBar
        room={room}
        offset={offset}
        nickname={self?.nickname}
        roleLabel={myRole?.name}
        switcher={Boolean(me.isSwitcher) && secretStillHidden}
        onRole={() => setRoleOpen(true)}
        onRules={() => setGuideOpen(true)}
        show3d={show3d}
        onToggle3d={toggle3d}
        online={online}
        extra={barControls}
        group={room.group?.name}
        points={self?.points}
      />
      {!online && <p className="banner warn">연결이 끊겼어요. 다시 연결되면 지금 단계와 내 역할로 자동으로 돌아와요.</p>}

      {/* Entering the room: the microphone's permission now, so a press in the game just speaks. */}
      {phase === "lobby" && <MicPrep key={room.roomId} room={room} engine={micEngine} />}
      <StartCountdown left={countdown} />
      <div className={`room-layout${show3d ? " with-table" : ""}${fullStage ? " full-stage" : ""}`}>
        {show3d && (
          <div className="stage">
            <TableView
              room={room}
              participants={participants}
              rounds={rounds}
              selfUid={me.uid}
              focusUid={talking === me.uid ? undefined : (autoFocus ?? (focus || undefined))}
              onSelect={selectAtTable}
              offset={offset}
              hand={ownHand(room, me)}
              pointAt={pointAt}
              voteCardsOpen={voteCardsOpen}
              event={event}
              eventWet={wet}
              host={phase === "lobby" ? undefined : tableHost}
            />
            {fullStage && (
              <>
                <div className="stage-center">{center}</div>
                <aside className="stage-panels" aria-label="게임 도구">
                  {side}
                </aside>
              </>
            )}
          </div>
        )}
        {!fullStage && (
          <div className="desk">
            {!room.paused && (
              <p className="todo-callout" data-testid="todo">
                <span>지금 할 일</span>
                {STUDENT_TODO[phase]}
              </p>
            )}
            {error && (
              <p className="error-box" role="alert">
                {error}
              </p>
            )}
            {phase === "lobby" && <LobbyFlow key={`${room.topicId}.${room.createdAt}`} room={room} me={me} participants={participants} busy={busy} offset={offset} onPrefs={(first, second) => void action("preferences", { first, second })} onReady={(ready) => void action("ready", { ready })} />}
            {phase !== "lobby" && (
              <>
                {center}
                {side}
                <Roster participants={participants} room={room} />
              </>
            )}
          </div>
        )}
        {room.paused && <PauseOverlay />}
      </div>

      {/* Everyone reads the event card before the questions open; then the questions are announced.
          A role switcher gets the soaked card, which only says it cannot be read. */}
      {phase === "event" && event && room.reading && <EventPopup room={room} event={event} wet={wet} participants={participants} read={Boolean(self?.submitted.includes("event"))} busy={busy} onRead={() => void action("read-event")} />}
      <PhaseBanner room={room} offset={offset} />
      {guideOpen && <PhaseGuide room={room} me={me} participants={participants} onClose={() => setGuideOpen(false)} />}
      {roleOpen && myRole && (
        <Sheet title="나의 역할" onClose={() => setRoleOpen(false)}>
          <p className="privacy-line">이 화면은 나에게만 보여요.</p>
          {secretStillHidden && <IdentityBanner me={me} />}
          <RoleCard role={myRole} label="나의 역할" />
        </Sheet>
      )}
    </main>
  );
}

/**
 * Before the game: watch the issue briefing, watch the rules, then pick roles. These steps fill
 * the whole screen; once roles are chosen the student is back in the lobby around the table.
 */
/** `bare`: at the 3D table the lobby shows nothing but the characters, so the summaries step aside. */
function LobbyFlow({ room, me, participants, busy, offset, onPrefs, onReady, bare }: { room: Room; me: Me; participants: Participant[]; busy: boolean; offset: number; onPrefs: (first: string, second: string) => void; onReady: (ready: boolean) => void; bare?: boolean }) {
  const key = `bridge.briefed.${room.roomId}.${room.createdAt}.${room.topicId}`;
  const [briefed, setBriefed] = useState(() => {
    try {
      return Boolean(me.preferences) || sessionStorage.getItem(key) === "1";
    } catch {
      return Boolean(me.preferences);
    }
  });
  const [videoDone, setVideoDone] = useState(false);
  // Remembered like the briefing: a reload while picking roles does not send them back to the rules video.
  const rulesKey = `bridge.rulesRead.${room.roomId}.${room.createdAt}`;
  const [rulesRead, setRulesRead] = useState(() => {
    try {
      return Boolean(me.preferences) || sessionStorage.getItem(rulesKey) === "1";
    } catch {
      return Boolean(me.preferences);
    }
  });
  const [rulesWatched, setRulesWatched] = useState(false);
  // The teacher only plays the videos: when the rules end, picking roles opens by itself.
  const [rulesEnded, setRulesEnded] = useState("");
  const [rechoosing, setRechoosing] = useState(false);
  // "나가기" closes the full-screen steps; the lobby then offers to continue where they stopped.
  const [away, setAway] = useState(false);
  // A real room: the teacher decides when the class watches each video, and everyone watches together.
  // Practice rooms have no `intro` and go at the student's own pace.
  const led = room.intro;
  const step = led ? (led.step === "rules" && rulesEnded === introKey(led) ? 2 : { waiting: 0, briefing: 0, rules: 1, roles: 2 }[led.step]) : !briefed ? 0 : !rulesRead ? 1 : 2;
  // Practice has no teacher-led step: leave mine where the classroom screen can follow it.
  useEffect(() => {
    if (led) return;
    try {
      sessionStorage.setItem(lobbyStepKey(room), String(step));
    } catch {
      /* The classroom screen then stays on the briefing. */
    }
  }, [led, step, room]);
  // The teacher moving on pulls everyone back in, even someone who stepped out.
  useEffect(() => {
    if (led) setAway(false);
  }, [led?.step, led?.startedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const finishBriefing = () => {
    setBriefed(true);
    try {
      sessionStorage.setItem(key, "1");
    } catch {
      /* ignore */
    }
  };
  const finishRules = () => {
    setRulesRead(true);
    try {
      sessionStorage.setItem(rulesKey, "1");
    } catch {
      /* ignore */
    }
  };

  if (step === 2 && me.preferences && !rechoosing && bare) return null;
  if (step === 2 && me.preferences && !rechoosing)
    return (
      <>
        <section className="panel">
          <PreferencePicker roles={room.topic.roles} saved={me.preferences} busy={busy} onSubmit={onPrefs} onEdit={() => setRechoosing(true)} />
        </section>
        <Roster participants={participants} room={room} />
        {led && participants.some((p) => p.uid === me.uid) && <ProfileEdit room={room} nickname={participants.find((p) => p.uid === me.uid)!.nickname} />}
      </>
    );

  // Until a video ends the bar only explains how to move on; at the end the video itself
  // offers "다시 보기" or the next step.
  if (away && bare)
    return (
      <button className="button primary large lobby-resume" data-testid="flow-resume" onClick={() => setAway(false)}>
        준비 이어서 하기 <ArrowRight size={18} />
      </button>
    );
  if (away)
    return (
      <>
        <section className="panel resume-panel" data-testid="flow-resume">
          <strong>아직 준비가 끝나지 않았어요</strong>
          <p className="muted">{["이슈 브리핑", "게임 규칙", "역할 고르기"][step]} 단계에서 멈췄어요. 역할을 골라야 게임에 참여할 수 있어요.</p>
          <button className="button primary full large" onClick={() => setAway(false)}>
            이어서 하기 <ArrowRight size={18} />
          </button>
        </section>
        <Roster participants={participants} room={room} />
      </>
    );

  const action = led ? null : step === 0 && !videoDone ? (
      <button className="button primary large" data-testid="briefing-done" disabled>
        브리핑을 끝까지 보면 넘어가요
      </button>
    ) : step === 1 && !rulesWatched ? (
      <button className="button primary large" data-testid="rules-done" disabled>
        규칙 영상을 끝까지 보면 넘어가요
      </button>
    ) : null;

  return (
    <FlowOverlay step={step} action={action} onExit={() => setAway(true)}>
      {step === 0 && (
        <>
          {led?.step === "waiting" ? (
            <div className="intro-waiting" data-testid="intro-waiting">
              <TeamReady room={room} me={me} participants={participants} busy={busy} onReady={onReady} />
            </div>
          ) : led ? (
            <IssueBriefing key={introKey(led)} briefing={room.topic.briefing} topicId={room.topicId} headline={room.topic.shortTitle} startAt={introElapsed(led, offset)} startPaused={led.pausedAt != null} />
          ) : (
            <IssueBriefing
              briefing={room.topic.briefing}
              topicId={room.topicId}
              headline={room.topic.shortTitle}
              onFinish={() => setVideoDone(true)}
              onNext={finishBriefing}
              nextLabel="다음: 게임 규칙"
            />
          )}
        </>
      )}
      {step === 1 && (
        <>
          <div className="flow-heading">
            <h2>게임 규칙</h2>
          </div>
          {led ? (
            <RulesVideo key={introKey(led)} startAt={introElapsed(led, offset)} startPaused={led.pausedAt != null} onFinish={() => setRulesEnded(introKey(led))} />
          ) : (
            <RulesVideo onFinish={() => setRulesWatched(true)} onNext={finishRules} nextLabel="역할 고르러 가기" />
          )}
          <details className="rules-text">
            <summary>규칙을 글로 보기</summary>
            <ol className="rules-list">
              {RULES.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ol>
            <p className="muted small">게임 속 상황: {room.topic.situation}</p>
          </details>
        </>
      )}
      {step === 2 && (
        <>
          <div className="flow-heading">
            <h2>내 생각과 가까운 역할은?</h2>
          </div>
          <PreferencePicker
            roles={room.topic.roles}
            saved={null}
            initial={me.preferences}
            busy={busy}
            onSubmit={(first, second) => {
              setRechoosing(false);
              onPrefs(first, second);
            }}
          />
        </>
      )}
    </FlowOverlay>
  );
}

/** Before the videos: who is in my group, and whether each of us is ready. */
function TeamReady({ room, me, participants, busy, onReady }: { room: Room; me: Me; participants: Participant[]; busy: boolean; onReady: (ready: boolean) => void }) {
  const self = participants.find((p) => p.uid === me.uid);
  const ready = Boolean(self?.ready);
  const count = participants.filter((p) => p.ready).length;
  return (
    <div className="team-ready" data-testid="team-ready">
      <h2>{room.group ? `${room.group.name} 팀원` : "함께하는 사람"}</h2>
      <p className="muted" aria-live="polite">
        준비 {count}/{participants.length}명
        {participants.length < room.minStudents && ` · ${room.minStudents - participants.length}명 더 들어와야 해요`}
      </p>
      <ul>
        {participants.map((p) => (
          <li key={p.uid} className={p.ready ? "ready" : ""} data-testid="team-member">
            <strong>{p.uid === me.uid ? `${p.nickname} (나)` : p.nickname}</strong>
            <span>{p.ready ? <><Check size={15} aria-hidden /> 준비 완료</> : "준비 전"}</span>
          </li>
        ))}
      </ul>
      <button className={`button large full ${ready ? "ghost" : "primary"}`} data-testid="ready" aria-pressed={ready} disabled={busy} onClick={() => onReady(!ready)}>
        {ready ? "준비 취소" : "준비"}
      </button>
      <p className="muted small">{ready ? "모두 준비되면 선생님이 영상을 틀어요." : "팀원을 확인하고 준비를 눌러 주세요."}</p>
      {self && <ProfileEdit room={room} nickname={self.nickname} />}
    </div>
  );
}

/** The pre-game steps take over the whole screen, with a browser full-screen toggle. */
function FlowOverlay({ step, action, onExit, children }: { step: number; action: React.ReactNode; onExit: () => void; children: React.ReactNode }) {
  const [full, setFull] = useState(Boolean(document.fullscreenElement));
  useEffect(() => {
    const change = () => setFull(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", change);
    // Lock the page behind the overlay while it is open.
    document.body.classList.add("flow-open");
    return () => {
      document.removeEventListener("fullscreenchange", change);
      document.body.classList.remove("flow-open");
    };
  }, []);
  // At the page root: inside the table's own layer it could never rise above the game bar. The app
  // shell keeps the page navigation's offset (`.with-navigation .flow-overlay`). On a fresh load this
  // renders before the shell is in the page, so the target is settled once it is there: a target that
  // changes later would rebuild everything inside (a rules video that just ended would start over).
  const [host, setHost] = useState<Element | null>(() => document.querySelector(".app-shell"));
  useLayoutEffect(() => {
    if (!host) setHost(document.querySelector(".app-shell") ?? document.body);
  }, [host]);
  const steps = ["이슈 브리핑", "게임 규칙", "역할 고르기"];
  if (!host) return null;
  return createPortal(
    <div className="flow-overlay" role="dialog" aria-modal="true" aria-label="게임 시작 전 준비" data-testid="flow-overlay">
      <header className="flow-top">
        <span className="brand-mark">
          whose side<span>?</span>
        </span>
        <ol className="lobby-steps" aria-label="시작 전 준비">
          {steps.map((label, i) => (
            <li key={label} className={i < step ? "done" : i === step ? "current" : ""} aria-current={i === step ? "step" : undefined}>
              <span className="num">{i < step ? <Check size={14} /> : i + 1}</span>
              <span className="step-label">{label}</span>
            </li>
          ))}
        </ol>
        <button
          className="icon-button"
          onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.())}
          aria-label={full ? "전체 화면 나가기" : "전체 화면"}
          title={full ? "전체 화면 나가기" : "전체 화면"}
        >
          {full ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
        </button>
        <button
          className="button ghost small flow-exit"
          data-testid="flow-exit"
          onClick={() => {
            if (document.fullscreenElement) void document.exitFullscreen();
            onExit();
          }}
        >
          <X size={16} /> 나가기
        </button>
      </header>
      <div className="flow-body">{children}</div>
      {action && <footer className="flow-action">{action}</footer>}
    </div>,
    host,
  );
}

/** Without the 3D table: the AI moderator's bubble as a strip, with the same tap for more time. */
function HostStrip({ host }: { host: AiHost }) {
  return (
    <section className={`panel host-strip${host.hint ? " is-hint" : ""}`} data-testid="ai-host">
      <div className="host-strip__head">
        <strong>AI 사회자</strong>
        <button type="button" className="text-button" data-testid="ai-host-voice" onClick={host.toggleVoice} aria-pressed={host.voiceOn}>
          {host.voiceOn ? "음성 끄기" : "음성 켜기"}
        </button>
      </div>
      <p aria-live="polite">{host.bubble}</p>
      {host.clickable && (
        <button type="button" className="button secondary full" data-testid="ai-host-add" onClick={host.onClick}>
          10초 추가하기
        </button>
      )}
    </section>
  );
}

/** My role and who I am, as one readable sheet. Only on my own screen. */
function RoleZoom({ me, role, roles, confirmed, disabled, onConfirm }: { me: Me; role: Role; roles: Role[]; confirmed: boolean; disabled: boolean; onConfirm: () => void }) {
  const switcher = Boolean(me.isSwitcher);
  return (
    <section className="panel role-sheet" role="dialog" aria-label="나의 역할" data-testid="role-zoom">
      <p className="privacy-line">
        <EyeOff size={15} aria-hidden /> 나에게만 보여요
      </p>
      <div className={`role-sheet-id${switcher ? " switcher" : ""}`} data-testid="identity">
        {switcher ? <VenetianMask size={30} aria-hidden /> : <Search size={30} aria-hidden />}
        <div>
          <strong>{switcher ? "나는 전환자예요" : "나는 일반 참가자예요"}</strong>
          <p>{switcher ? "내가 고르지 않은 역할이에요. 들키지 않게 이 역할처럼 말해요." : "전환자가 누구인지 찾아보세요."}</p>
        </div>
      </div>
      <div className="role-sheet-head">
        <RoleAvatar name={role.name} index={roles.findIndex((r) => r.id === role.id)} />
        <div>
          <span className="eyebrow">나의 역할</span>
          <h2>{role.name}</h2>
          <p>{role.intro}</p>
        </div>
      </div>
      <dl className="role-sheet-body">
        <dt>목표</dt>
        <dd className="role-sheet-goal">{role.goal}</dd>
        <dt>걱정하는 점</dt>
        <dd>
          <ul>
            {role.concerns.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </dd>
      </dl>
      {confirmed ? (
        <p className="success-line role-zoom-done">
          <Check size={18} aria-hidden /> 확인했어요
        </p>
      ) : (
        <button className="button primary large full" disabled={disabled} onClick={onConfirm}>
          역할을 확인했어요
        </button>
      )}
    </section>
  );
}

/** The microphone, small in the corner: just the buttons, which stay off until the microphone is free. */
function MicPopup({ room, me, api, micEngine, allowTyping }: { room: Room; me: Me; api: RoomApi; micEngine: SpeechEngine; allowTyping?: boolean }) {
  const mine = room.turn?.uid === me.uid && room.turn.stage !== "qa";
  const note = mine ? "내 차례예요" : "";
  return (
    <div className={`panel float-pop mic-popup${mine ? " mine" : ""}`} data-testid="floor-card" aria-live="polite">
      {note && <p className="mic-note">{note}</p>}
      <MicControls room={room} me={me} api={api} engine={micEngine} allowTyping={allowTyping} />
    </div>
  );
}

/**
 * The event card, over everything, until every student has read it. "다 읽었어요" counts me in;
 * then it waits for the others, so nobody gets a head start on the questions. A role switcher gets
 * the soaked card here: told, at the same moment as everyone, that they play without it.
 */
function EventPopup({ event, wet, participants, read, busy, onRead }: { room: Room; event: Event; wet: boolean; participants: Participant[]; read: boolean; busy: boolean; onRead: () => void }) {
  const done = participants.filter((p) => p.submitted.includes("event")).length;
  return (
    <div className="event-pop" role="dialog" aria-modal="true" aria-label={`사건 카드: ${event.title}`} data-testid="event-popup">
      <div className="event-pop-card">
        <EventCard event={event} wet={wet} />
        {read ? (
          <p className="event-pop-wait" role="status">
            <span className="spinner" aria-hidden /> 친구들이 읽고 있어요 · {done}/{participants.length}명
          </p>
        ) : (
          <button className="button primary large full event-pop-read" data-testid="event-read" autoFocus disabled={busy} onClick={onRead}>
            <Check size={18} aria-hidden /> {wet ? "확인했어요" : "다 읽었어요"}
          </button>
        )}
      </div>
    </div>
  );
}

function QuestionsPopup({ rounds, participants, me, room, offset, busy, onHint }: { rounds: Rounds; participants: Participant[]; me: Me; room: Room; offset: number; busy: boolean; onHint: () => Promise<unknown> }) {
  const { floor } = useFloor(room, offset);
  return (
    <details className="panel float-pop questions" open>
      <summary>{room.phase === "deduce" ? "의견과 질문" : "질문"}</summary>
      {/* Suggested questions: only while questions are open in the event phase. */}
      {room.phase === "event" && !room.reading && <HintQuestions me={me} busy={busy} onOpen={onHint} />}
      <QuestionList room={room} participants={participants} rounds={rounds} floor={floor} myUid={me.uid} />
    </details>
  );
}

/** The result as a popup over the table. Its header holds the close button; closed, a small button brings it back. */
/** The result stage shows this alone: no cards, no closing it; only leaving the game. */
function ResultPopup({ reveal, participants, room, me }: { reveal?: Reveal; participants: Participant[]; room: Room; me: Me }) {
  return (
    <section className="panel result-popup" role="dialog" aria-label="게임 결과" data-testid="result-popup">
      <header className="result-head">
        <strong>{room.phase === "ended" ? "게임이 끝났어요" : "결과"}</strong>
      </header>
      {reveal ? <RevealView reveal={reveal} participants={participants} topic={room.topic} myUid={me.uid} /> : <EndedEarly participants={participants} myUid={me.uid} />}
      {/* ponytail: leaves to the home screen; a practice game stays saved until "처음부터 다시". */}
      <Link to="/" className="button primary large result-exit" data-testid="game-exit">
        게임 종료
      </Link>
    </section>
  );
}

function Roster({ participants, room }: { participants: Participant[]; room: Room }) {
  return (
    <details className="panel roster">
      <summary>
        함께하는 사람 {participants.length}명
        {room.phase === "lobby" && <span className="muted small"> · {room.minStudents}~{room.maxStudents}명이 모이면 시작해요</span>}
      </summary>
      <ul>
        {participants.map((p) => (
          <li key={p.uid}>
            <strong>{p.nickname}</strong>
            {p.roleId ? <span className="role-tag">{roleName(room.topic, p.roleId)}</span> : <span className="muted small">{p.prefsDone ? "역할 선택 완료" : "준비 중"}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}
