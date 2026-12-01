import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import type { ClassLookup, Room, Snapshot } from "../../types/game";
import { rememberNickname } from "./roomStorage";

/**
 * Before the game a student can fix a mistyped name, and in a class move to the group they really sit in.
 * A move lands them in the other group's room, so the page reloads there.
 */
export default function ProfileEdit({ room, nickname }: { room: Room; nickname: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(nickname);
  const [group, setGroup] = useState(room.group?.index ?? 0);
  const [groups, setGroups] = useState<ClassLookup["groups"] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const classCode = room.group?.classCode;

  useEffect(() => {
    if (!open || !classCode) return;
    let alive = true;
    api<ClassLookup>("/api/classes/lookup", { code: classCode })
      .then((found) => alive && setGroups(found.groups))
      .catch((e) => alive && setError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [open, classCode]);

  const start = () => {
    setName(nickname);
    setGroup(room.group?.index ?? 0);
    setError("");
    setOpen(true);
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const next = name.trim();
    setBusy(true);
    setError("");
    try {
      if (classCode) {
        const moved = await api<Snapshot>("/api/classes/move", { code: classCode, nickname: next, group });
        rememberNickname(next);
        if (moved.room.roomId !== room.roomId) return void window.location.assign(`/room/${moved.room.roomId}`);
      } else {
        await api<Snapshot>(`/api/rooms/${room.roomId}/rename`, { nickname: next });
        rememberNickname(next);
      }
      setOpen(false);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };

  if (!open)
    return (
      <button type="button" className="text-button" data-testid="profile-edit" onClick={start}>
        {classCode ? "이름이나 모둠을 잘못 골랐나요? 바꾸기" : "이름을 잘못 적었나요? 바꾸기"}
      </button>
    );

  const unchanged = name.trim() === nickname && group === (room.group?.index ?? 0);
  return (
    <form className="profile-edit" onSubmit={save} data-testid="profile-edit-form">
      <label className="field-label" htmlFor="profile-name">
        이름
      </label>
      <input id="profile-name" value={name} onChange={(e) => setName(e.target.value)} minLength={1} maxLength={12} required autoComplete="off" />
      {classCode && (
        <>
          <span className="field-label">모둠</span>
          {groups ? (
            <div className="profile-groups" role="radiogroup" aria-label="모둠">
              {groups.map((g) => {
                const mine = g.index === room.group?.index;
                const closed = !mine && (g.phase !== "lobby" || g.count >= g.max);
                return (
                  <button key={g.index} type="button" role="radio" aria-checked={group === g.index} className={`button small ${group === g.index ? "primary" : "secondary"}`} disabled={busy || closed} onClick={() => setGroup(g.index)}>
                    {g.name}
                    <small>{g.phase !== "lobby" ? "시작함" : `${g.count}/${g.max}명`}</small>
                  </button>
                );
              })}
            </div>
          ) : (
            !error && <p className="muted small">모둠을 불러오는 중이에요.</p>
          )}
        </>
      )}
      {error && (
        <p className="error-box" role="alert">
          {error}
        </p>
      )}
      <div className="profile-actions">
        <button type="submit" className="button primary" disabled={busy || unchanged || !name.trim()}>
          {busy ? "바꾸는 중…" : "바꾸기"}
        </button>
        <button type="button" className="button ghost" disabled={busy} onClick={() => setOpen(false)}>
          취소
        </button>
      </div>
      {classCode && <p className="muted small">모둠을 옮기면 준비와 역할 선택은 새 모둠에서 다시 해요.</p>}
    </form>
  );
}
