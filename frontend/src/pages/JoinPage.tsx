import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight, LockKeyhole } from "lucide-react";
import { api, ApiError } from "../lib/api";
import type { ClassLookup, Snapshot } from "../types/game";
import { rememberNickname, savedNickname } from "../features/room/roomStorage";

export default function JoinPage() {
  const [search] = useSearchParams();
  const [code, setCode] = useState((search.get("code") || "").toUpperCase());
  const [nickname, setNickname] = useState(savedNickname());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // A class code (several groups): the student picks their group, or lets the server seat them.
  const [lesson, setLesson] = useState<ClassLookup | null>(null);
  const navigate = useNavigate();

  const enter = async (group?: number | null) => {
    setBusy(true);
    setError("");
    try {
      const snapshot = await api<Snapshot>("/api/classes/join", { nickname: nickname.trim(), code: code.trim().toUpperCase(), ...(group != null ? { group } : {}) });
      navigate(`/room/${snapshot.room.roomId}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const join = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    rememberNickname(nickname.trim());
    const value = code.trim().toUpperCase();
    try {
      const found = await api<ClassLookup>("/api/classes/lookup", { code: value });
      // Already in a group of this class: straight back to it.
      if (found.joined !== null) return void (await enter(found.joined));
      setLesson(found);
      setBusy(false);
      return;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) {
        setError((e as Error).message);
        setBusy(false);
        return;
      }
    }
    try {
      const snapshot = await api("/api/rooms/join", { nickname: nickname.trim(), code: value });
      navigate(`/room/${snapshot.room.roomId}`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  if (lesson)
    return (
      <main className="join">
        <section className="panel join-card" data-testid="group-picker">
          <span className="eyebrow">학생 입장 · {nickname.trim()}</span>
          <h1>내 모둠을 골라 주세요</h1>
          <p className="muted small">{lesson.title}</p>
          <div className="group-pick">
            {lesson.groups.map((g) => {
              const closed = g.phase !== "lobby" || g.count >= g.max;
              return (
                <button key={g.index} className="button secondary" data-testid={`group-${g.index}`} disabled={busy || closed} onClick={() => void enter(g.index)}>
                  {g.name}
                  <small>{g.phase !== "lobby" ? "이미 시작함" : `${g.count}/${g.max}명`}</small>
                </button>
              );
            })}
          </div>
          <button className="button primary full large" data-testid="group-auto" disabled={busy} onClick={() => void enter(null)}>
            {busy ? "들어가는 중…" : "선생님이 정해 준 모둠이 없어요 · 자동으로 들어가기"} <ArrowRight size={18} />
          </button>
          {error && (
            <p className="error-box" role="alert">
              {error}
            </p>
          )}
          <button className="text-button" onClick={() => setLesson(null)}>
            코드 다시 입력하기
          </button>
        </section>
      </main>
    );

  return (
    <main className="join">
      <form className="panel join-card" onSubmit={join}>
        <span className="eyebrow">학생 입장</span>
        <h1>게임에 들어가기</h1>
        <label className="field-label" htmlFor="code">
          방 코드 또는 수업 코드 6자리
        </label>
        <input
          id="code"
          className="code-input"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          minLength={6}
          maxLength={6}
          pattern="[A-Za-z0-9]{6}"
          required
          autoComplete="off"
          placeholder="ABC123"
        />
        <label className="field-label" htmlFor="nickname">
          이름
        </label>
        <input
          id="nickname"
          value={nickname}
          onChange={(e) => setNickname(e.target.value)}
          minLength={1}
          maxLength={12}
          required
          autoComplete="off"
          placeholder="내 이름 (12자 이내)"
        />
        {error && (
          <p className="error-box" role="alert">
            {error}
          </p>
        )}
        <button className="button primary full large" type="submit" disabled={busy || !nickname.trim() || code.length !== 6}>
          {busy ? "들어가는 중…" : "입장하기"} <ArrowRight size={18} />
        </button>
        <p className="muted small">
          <LockKeyhole size={13} aria-hidden /> 회원가입 없이 이 기기의 익명 세션으로 참여해요. 연결이 끊겨도 같은 기기로 다시 들어오면 내 역할로 돌아와요.
        </p>
        <p className="muted small" data-testid="join-terms">
          입장하면 <Link to="/terms">이용약관</Link>에 동의하는 것으로 봐요. 게임 중 녹음한 내 음성과 발언은 GPT 같은 외부 AI 서비스로 보내져 받아쓰기와 정리에 활용될 수 있어요.
        </p>
      </form>
    </main>
  );
}
