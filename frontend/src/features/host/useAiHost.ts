// The AI moderator: the clock in the middle seat of the table. It follows the game the server runs and
// says what happens next in a speech bubble and out loud (the browser's own speech synthesis; nothing
// is sent anywhere). In question time it offers 10 more seconds, once per student.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Participant, Room } from "../../types/game";
import { inQuestionTime } from "../game/phases";

export const ADD_TIME_HINT = "저를 클릭하면 10초가 추가됩니다.";
const VOICE_KEY = "bridge.hostVoice";
/** A new announcement stays in the bubble this long before question time's hint comes back. */
const FRESH_MS = 7000;

export interface AiHost {
  /** What the bubble says now. */
  bubble: string;
  /** The bubble is question time's standing offer, not an announcement. */
  hint: boolean;
  clickable: boolean;
  speaking: boolean;
  voiceOn: boolean;
  onClick: () => void;
  toggleVoice: () => void;
}

/** What the moderator says about the game as it is now; `key` changes whenever there is something new to say. */
export function announcement(room: Room, participants: Participant[], selfUid?: string): { key: string; text: string } {
  const name = (uid?: string | null) => participants.find((p) => p.uid === uid)?.nickname ?? "다음 사람";
  if (room.paused) return { key: "paused", text: "선생님이 잠시 진행을 멈췄어요. 다시 시작할 때까지 기다려 주세요." };
  switch (room.phase) {
    case "lobby":
      return { key: "lobby", text: "어서 오세요! 저는 오늘 토론을 진행할 AI 사회자예요. 모두 모이면 시작할게요." };
    case "role":
      return { key: "role", text: "역할이 정해졌어요. 내 역할 카드를 확인해 주세요." };
    case "statement": {
      const turn = room.turn;
      if (turn?.stage === "qa") return { key: "statement:qa", text: "모두 발표했어요. 이제 질문과 답변 시간이에요. 궁금한 점은 질문, 대답은 답변 버튼을 눌러 말해 주세요." };
      const who = turn?.uid === selfUid ? `${name(turn?.uid)}님, 말하기 버튼을 눌러 주세요.` : `${name(turn?.uid)}님 차례예요.`;
      return { key: `statement:${turn?.uid}`, text: turn?.index ? `다음은 ${who}` : `입장 발표를 시작할게요. 첫 번째는 ${who}` };
    }
    case "event":
      return room.reading
        ? { key: "event:read", text: "사건이 일어났어요! 사건 카드를 읽어 주세요." }
        : { key: "event:qa", text: "질문과 답변을 시작할게요. 사건에 대해 서로 물어보고 답해 주세요." };
    case "deduce":
      return { key: "deduce", text: "최후 추론 시간이에요. 누가 전환자 같은지 이유를 들어 말해 주세요." };
    case "vote":
      return { key: "vote", text: "투표 시간이에요. 전환자라고 생각하는 사람을 골라 주세요." };
    case "reveal":
      return { key: "reveal", text: "투표가 끝났어요. 결과를 공개할게요!" };
    case "ended":
      return { key: "ended", text: "게임이 끝났어요. 모두 수고했어요!" };
    default:
      return { key: room.phase, text: "" };
  }
}

function koreanVoice() {
  const voices = window.speechSynthesis.getVoices().filter((v) => v.lang.replace("_", "-").toLowerCase().startsWith("ko"));
  return voices.find((v) => /google|heami|sunhi|yuna|injoon/i.test(v.name)) ?? voices[0];
}

/**
 * `onAddTime` only on a student's screen (the teacher's table cannot be tapped). `voice` off on screens
 * that should stay quiet. `micLive`: this device's microphone is listening, so the moderator keeps its
 * voice down rather than end up in the record.
 */
export function useAiHost({
  room,
  participants,
  selfUid,
  offset = 0,
  onAddTime,
  voice = true,
  micLive = false,
}: {
  room: Room;
  participants: Participant[];
  selfUid?: string;
  offset?: number;
  onAddTime?: () => Promise<unknown> | void;
  voice?: boolean;
  micLive?: boolean;
}): AiHost {
  const current = announcement(room, participants, selfUid);
  const [message, setMessage] = useState<{ text: string; at: number }>(() => ({ text: current.text, at: 0 }));
  const [speaking, setSpeaking] = useState(false);
  const [voiceOn, setVoiceOn] = useState(() => {
    try {
      return localStorage.getItem(VOICE_KEY) !== "off";
    } catch {
      return true;
    }
  });
  const [, tick] = useState(0);
  const canSpeak = voice && typeof window !== "undefined" && "speechSynthesis" in window;
  const quiet = useRef({ voiceOn, micLive, canSpeak });
  quiet.current = { voiceOn, micLive, canSpeak };

  const say = useCallback((text: string, aloud = true) => {
    if (!text) return;
    setMessage({ text, at: Date.now() });
    const { voiceOn: on, micLive: live, canSpeak: able } = quiet.current;
    if (!aloud || !on || live || !able) return;
    const synth = window.speechSynthesis;
    synth.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "ko-KR";
    const chosen = koreanVoice();
    if (chosen) utterance.voice = chosen;
    utterance.rate = 1.05;
    utterance.pitch = 1.1;
    utterance.onstart = () => setSpeaking(true);
    utterance.onend = utterance.onerror = () => setSpeaking(false);
    synth.speak(utterance);
  }, []);

  // Something new in the game: say it. Not on the first look (a reload must not repeat the last line aloud).
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (last.current === null) {
      last.current = current.key;
      return;
    }
    if (last.current === current.key) return;
    const resumed = last.current === "paused";
    last.current = current.key;
    say(resumed ? `다시 시작할게요. ${current.text}` : current.text);
  }, [current.key, current.text, say]);

  // Someone tapped the clock.
  const bonusAt = room.bonus?.at;
  const seenBonus = useRef(bonusAt);
  useEffect(() => {
    if (!bonusAt || bonusAt === seenBonus.current) return;
    seenBonus.current = bonusAt;
    const who = room.bonus!.uid === selfUid ? "" : `${participants.find((p) => p.uid === room.bonus!.uid)?.nickname ?? "누군가"}님이 `;
    say(`${who}시간을 ${room.bonus!.seconds}초 늘렸어요!`);
  }, [bonusAt]); // eslint-disable-line react-hooks/exhaustive-deps

  // Thirty seconds left for questions: a heads-up, once per stretch of question time.
  const questionTime = inQuestionTime(room) && !room.paused;
  const warned = useRef("");
  useEffect(() => {
    const t = setInterval(() => {
      tick((n) => n + 1);
      if (!questionTime || !room.phaseEndsAt) return;
      const left = room.phaseEndsAt - (Date.now() + offset);
      const stretch = `${room.phase}:${room.turn?.stage ?? ""}:${room.phaseVersion}`;
      if (left <= 30_000 && left > 20_000 && warned.current !== stretch) {
        warned.current = stretch;
        say("질의응답 시간이 30초 남았어요.");
      }
    }, 1000);
    return () => clearInterval(t);
  }, [questionTime, room.phaseEndsAt, room.phase, room.turn?.stage, room.phaseVersion, offset, say]);

  // My own microphone came on: stop talking over it.
  useEffect(() => {
    if (micLive && canSpeak) window.speechSynthesis.cancel();
  }, [micLive, canSpeak]);
  useEffect(() => () => {
    if (canSpeak) window.speechSynthesis.cancel();
  }, [canSpeak]);

  const used = Boolean(participants.find((p) => p.uid === selfUid)?.timeAdded);
  const onClick = useCallback(() => {
    if (!onAddTime) return;
    if (!questionTime) return say("질의응답 시간에만 저를 눌러 시간을 늘릴 수 있어요.", false);
    if (used) return say("10초 추가는 한 사람당 한 번만 쓸 수 있어요.", false);
    void Promise.resolve(onAddTime()).catch(() => {});
  }, [onAddTime, questionTime, used, say]);

  const toggleVoice = useCallback(() => {
    setVoiceOn((on) => {
      try {
        localStorage.setItem(VOICE_KEY, on ? "off" : "on");
      } catch {
        /* Only for this visit. */
      }
      if (on && canSpeak) window.speechSynthesis.cancel();
      return !on;
    });
  }, [canSpeak]);

  const fresh = Date.now() - message.at < FRESH_MS;
  const hint = questionTime && !fresh;
  return {
    bubble: hint ? ADD_TIME_HINT : message.text,
    hint,
    clickable: Boolean(onAddTime) && questionTime,
    speaking,
    voiceOn,
    onClick,
    toggleVoice,
  };
}
