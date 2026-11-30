import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { doc, onSnapshot, serverTimestamp, setDoc } from "firebase/firestore";
import { ArrowRight } from "lucide-react";
import { db } from "../../lib/firebase";
import { TERMS_VERSION } from "../legal/terms";

/** What a teacher tells us once, right after their first sign-in. Stored on teachers/{uid}, theirs alone. */
export interface TeacherProfile {
  university: string;
  course: string;
  termsVersion: string;
}

export const PROFILE_LIMIT = 60;

/** `undefined` while loading, `null` when there is none yet (or it predates the current terms). */
export function useTeacherProfile(uid: string) {
  const [profile, setProfile] = useState<TeacherProfile | null | undefined>(undefined);
  const [error, setError] = useState("");
  useEffect(() => {
    setProfile(undefined);
    return onSnapshot(
      doc(db, "teachers", uid),
      (snap) => {
        const data = snap.data() as Partial<TeacherProfile> | undefined;
        setError("");
        setProfile(data?.university && data.course && data.termsVersion === TERMS_VERSION ? (data as TeacherProfile) : null);
      },
      () => setError("선생님 정보를 불러오지 못했어요. 연결을 확인한 뒤 새로고침해 주세요."),
    );
  }, [uid]);
  return { profile, error };
}

/** University and course name, and agreeing to the terms. Shown before anything else for a new teacher. */
export function TeacherProfileForm({ uid, initial, onDone }: { uid: string; initial?: TeacherProfile | null; onDone?: () => void }) {
  const [university, setUniversity] = useState(initial?.university ?? "");
  const [course, setCourse] = useState(initial?.course ?? "");
  const [agreed, setAgreed] = useState(!!initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await setDoc(doc(db, "teachers", uid), { university: university.trim(), course: course.trim(), termsVersion: TERMS_VERSION, agreedAt: serverTimestamp() });
      onDone?.();
    } catch {
      setError("저장하지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요.");
    }
    setBusy(false);
  };

  return (
    <main className="setup teacher-login">
      <form className="panel login-card profile-card" onSubmit={save} data-testid="teacher-profile">
        <span className="eyebrow">선생님 정보</span>
        <h1>{initial ? "선생님 정보 고치기" : "수업 정보를 알려 주세요"}</h1>
        <p className="muted">처음 한 번만 적으면 돼요. 내 계정에만 저장하고, 화면 위쪽 내 이름 옆에 보여요.</p>
        <label className="field-label" htmlFor="profile-university">
          학교명
        </label>
        <input id="profile-university" data-testid="profile-university" value={university} onChange={(e) => setUniversity(e.target.value)} maxLength={PROFILE_LIMIT} required autoComplete="organization" placeholder="예: 가나다중학교" />
        <label className="field-label" htmlFor="profile-course">
          교과목명
        </label>
        <input id="profile-course" data-testid="profile-course" value={course} onChange={(e) => setCourse(e.target.value)} maxLength={PROFILE_LIMIT} required autoComplete="off" placeholder="예: 사회 문제와 토론" />
        <label className="profile-terms">
          <input type="checkbox" data-testid="profile-terms" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} required />
          <span>
            <Link to="/terms" target="_blank" rel="noopener">
              이용약관
            </Link>
            을 읽었고 동의해요. 학생의 녹음된 음성과 발언이 GPT 같은 외부 AI 서비스에 보내져 활용될 수 있다는 내용도 포함돼요.
          </span>
        </label>
        {error && (
          <p className="error-box" role="alert">
            {error}
          </p>
        )}
        <div className="profile-actions">
          {initial && onDone && (
            <button type="button" className="button ghost" onClick={onDone}>
              취소
            </button>
          )}
          <button type="submit" className="button primary large" data-testid="profile-save" disabled={busy || !university.trim() || !course.trim() || !agreed}>
            {busy ? "저장하는 중…" : "저장하고 시작하기"} <ArrowRight size={18} />
          </button>
        </div>
      </form>
    </main>
  );
}
