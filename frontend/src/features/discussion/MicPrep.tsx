import { useEffect, useState } from "react";
import { Mic } from "lucide-react";
import Sheet from "../../components/Sheet";
import type { Room } from "../../types/game";
import type { SpeechEngine } from "./useSpeechCapture";

/** What the microphone hears and where it goes. Read once per game, in the lobby or at the first press. */
export const NOTICE: Record<SpeechEngine, string[]> = {
  server: [
    "버튼이나 키를 누르면 내 기기의 마이크가 켜지고, 말이 끝나거나 시간이 다 되면 꺼져요. 켜져 있을 때만 들어요.",
    "기기를 입 가까이 대고 말해 주세요. 다른 모둠의 말이 내 이름으로 적히면 말한 뒤 바로 지우고 다시 적을 수 있어요.",
    "녹음된 음성은 글로 바꾸기 위해 GPT·Gemini 같은 외부 AI 서비스로 보내져 활용될 수 있어요. 이 서비스는 음성 파일을 저장하지 않아요.",
    "받아쓴 글은 표현 점검을 거쳐 이 게임의 발언 기록으로 남아요. 틀린 부분은 선생님이 고치거나 지울 수 있어요.",
  ],
  browser: ["이 브라우저의 음성 인식 기능을 써요. 브라우저에 따라 음성이 제조사 서버로 전송될 수 있어요.", "마이크가 켜져 있을 때만 들어요. 받아쓴 글은 이 브라우저에만 저장돼요."],
};

export const noticeKey = (room: Room) => `bridge.micNotice.${room.roomId}.${room.createdAt}`;
const laterKey = (room: Room) => `bridge.micLater.${room.roomId}.${room.createdAt}`;

function read(storage: Storage | undefined, key: string) {
  try {
    return storage?.getItem(key) === "1";
  } catch {
    return false;
  }
}

function write(storage: Storage | undefined, key: string) {
  try {
    storage?.setItem(key, "1");
  } catch {
    /* It just asks again next time. */
  }
}

export const noticeAlreadyRead = (key: string) => read(globalThis.localStorage, key);
export const rememberNotice = (key: string) => write(globalThis.localStorage, key);

export function NoticeList({ engine }: { engine: SpeechEngine }) {
  return (
    <>
      <ul className="mic-notice">
        {NOTICE[engine].map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p className="muted small">
        자세한 내용은{" "}
        <a href="/terms" target="_blank" rel="noopener">
          이용약관
        </a>
        에 있어요.
      </p>
    </>
  );
}

/** Whether this game will open the microphone at all on this device. */
export function needsMicrophone(room: Room, engine: SpeechEngine) {
  if (engine === "server" && room.settings.capture === "typed") return false;
  return typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function";
}

/**
 * On entering the room: read what the microphone does and let the browser ask for it now, so that in
 * the game a press only takes the floor. The permission is checked and the microphone closed again
 * straight away; it listens only while the student holds the floor. "나중에" leaves a small button to
 * come back, and the game still asks at the first press.
 */
export default function MicPrep({ room, engine }: { room: Room; engine: SpeechEngine }) {
  const key = noticeKey(room);
  const [ready, setReady] = useState(() => noticeAlreadyRead(key));
  const [open, setOpen] = useState(() => !ready && !read(globalThis.sessionStorage, laterKey(room)));
  const [state, setState] = useState<"idle" | "asking" | "blocked" | "error">("idle");

  useEffect(() => {
    // Already refused for this site: say how to undo it instead of a button that cannot work.
    const permissions = navigator.permissions as Permissions | undefined;
    void permissions
      ?.query({ name: "microphone" as PermissionName })
      .then((status) => status.state === "denied" && setState("blocked"))
      .catch(() => {});
  }, []);

  if (ready || !needsMicrophone(room, engine)) return null;

  const allow = async () => {
    setState("asking");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      rememberNotice(key);
      setReady(true);
    } catch (e) {
      setState((e as DOMException).name === "NotAllowedError" ? "blocked" : "error");
    }
  };
  const later = () => {
    write(globalThis.sessionStorage, laterKey(room));
    setOpen(false);
  };

  if (!open)
    return (
      <button className="button secondary small mic-prep-reopen" data-testid="mic-prep-open" onClick={() => setOpen(true)}>
        <Mic size={15} aria-hidden /> 마이크 미리 허용하기
      </button>
    );

  return (
    <Sheet title="마이크를 미리 준비해요" onClose={later}>
      <div data-testid="mic-prep">
        <p>게임에서는 내 기기의 마이크로 직접 말해요. 지금 허용해 두면 게임 중에는 버튼만 누르면 바로 말할 수 있어요.</p>
        <NoticeList engine={engine} />
        {state === "blocked" && (
          <p className="mic-problem" role="alert">
            마이크 사용이 막혀 있어요. 주소창 왼쪽의 사이트 설정에서 마이크를 허용한 뒤 다시 눌러 주세요.
          </p>
        )}
        {state === "error" && (
          <p className="mic-problem" role="alert">
            마이크를 찾지 못했어요. 마이크가 연결되어 있는지 확인하고 다시 눌러 주세요.
          </p>
        )}
        <button className="button primary full large" data-testid="mic-prep-allow" disabled={state === "asking"} onClick={() => void allow()}>
          <Mic size={18} /> {state === "asking" ? "브라우저에서 허용을 눌러 주세요…" : "확인했어요. 마이크 허용하기"}
        </button>
        <button className="button ghost full" data-testid="mic-prep-later" onClick={later}>
          나중에
        </button>
      </div>
    </Sheet>
  );
}
