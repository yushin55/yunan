import { useCallback, useEffect, useRef, useState } from "react";
import type { ClassSnapshot, Snapshot } from "../../types/game";
import type { RoomApi } from "../room/useRoom";
import { act, createPractice, MORE_NAMES, PracticeError, teacherSnapshot, tick, TOPICS, type PracticeState } from "./engine";
import { pick } from "./rules";
import { practiceStorageKey } from "./usePractice";

/**
 * A practice class: several practice games at once, like a real class with several groups. The
 * player sits in one group (`mine`) with five computer players; every other group has six computer
 * players and plays by itself once started. All groups run on this browser's clock and are kept here.
 */
export interface PracticeClass {
  version: 1;
  topicId: string;
  title: string;
  mine: number;
  groups: { name: string; state: PracticeState }[];
}

export type ClassResults = NonNullable<ClassSnapshot["results"]>;
export const PRACTICE_GROUP_CHOICES = [1, 2, 3, 4] as const;
const classKey = () => `${practiceStorageKey()}.class`;

function load(key: string): PracticeClass | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    return value?.version === 1 && value.groups?.every((g: { state?: PracticeState }) => g.state?.version === 6) ? value : null;
  } catch {
    return null;
  }
}

function save(key: string, value: PracticeClass | null) {
  try {
    if (value) localStorage.setItem(key, JSON.stringify(value));
    else localStorage.removeItem(key);
  } catch {
    /* Still works without storage; it just won't survive a reload. */
  }
}

export function createPracticeClass(nickname: string, topicId: string | null, count: number, now = Date.now()): PracticeClass {
  const topic = TOPICS.find((t) => t.topicId === topicId) ?? pick(TOPICS, Math.random);
  const groups = Array.from({ length: count }, (_, index) => {
    const name = `${index + 1}모둠`;
    const group = { classId: "practice", classCode: "연습", index, name };
    // The player's group keeps the usual five partners; the others take six names each from the rest.
    const seating = index === 0 ? { group, player: true, names: ["하늘", "도윤", "서연", "지우", "민준"] } : { group, player: false, names: MORE_NAMES.slice((index - 1) * 6, index * 6) };
    return { name, state: createPractice(nickname, topic.topicId, now, seating) };
  });
  return { version: 1, topicId: topic.topicId, title: topic.title, mine: 0, groups };
}

/** Same shape as useRoom for every group, so the real screens run on top of the offline engine. */
export function usePracticeClass() {
  const [storageKey] = useState(classKey);
  const [klass, setKlass] = useState<PracticeClass | null>(() => load(storageKey));
  const [errors, setErrors] = useState<Record<number, string>>({});
  const current = useRef(klass);

  const commit = useCallback(
    (next: PracticeClass | null) => {
      current.current = next;
      setKlass(next);
      save(storageKey, next);
    },
    [storageKey],
  );

  // Every group keeps moving, whichever screen is open, as the groups of a real class do.
  useEffect(() => {
    const timer = setInterval(() => {
      const now = current.current;
      if (!now) return;
      let changed = false;
      const groups = now.groups.map((g) => {
        const next = tick(g.state);
        if (!next) return g;
        changed = true;
        return { ...g, state: next };
      });
      if (changed) commit({ ...now, groups });
    }, 500);
    return () => clearInterval(timer);
  }, [commit]);

  const setError = useCallback((index: number, message: string) => setErrors((cur) => (cur[index] === message ? cur : { ...cur, [index]: message })), []);

  /** One action in one group; a refused action becomes that group's error message, as on the server. */
  const run = useCallback(
    (index: number, name: string, body: Record<string, unknown> = {}): { ok: true; snapshot: Snapshot } | { ok: false; error: string } => {
      const now = current.current;
      const group = now?.groups[index];
      if (!now || !group) return { ok: false, error: "모둠을 찾지 못했어요." };
      try {
        const { state } = act(group.state, name, body);
        commit({ ...now, groups: now.groups.map((g, i) => (i === index ? { ...g, state } : g)) });
        return { ok: true, snapshot: state.snapshot };
      } catch (e) {
        if (!(e instanceof PracticeError)) throw e;
        return { ok: false, error: e.message };
      }
    },
    [commit],
  );

  const apiFor = useCallback(
    (index: number, teacher: boolean): RoomApi | null => {
      const group = klass?.groups[index];
      if (!group) return null;
      const action = async (name: string, body: Record<string, unknown> = {}) => {
        setError(index, "");
        const result = run(index, name, body);
        if (result.ok) return result.snapshot;
        setError(index, result.error);
        return null;
      };
      return {
        state: teacher ? teacherSnapshot(group.state) : group.state.snapshot,
        status: "ready",
        error: errors[index] ?? "",
        setError: (message) => setError(index, typeof message === "function" ? message(errors[index] ?? "") : message),
        busy: false,
        online: true,
        offset: 0,
        action,
        quiet: async (name: string, body: Record<string, unknown> = {}) => void run(index, name, body),
      };
    },
    [klass, errors, run, setError],
  );

  /** The class controls: the same action in every group it applies to, with a result for each. */
  const actAll = useCallback(
    (name: string): ClassResults => {
      const now = current.current;
      if (!now) return [];
      const results: ClassResults = [];
      now.groups.forEach((g, index) => {
        const phase = current.current!.groups[index].state.snapshot.room.phase;
        // As on the server: start only groups still waiting, end only groups that have their result.
        if (name === "start" && phase !== "lobby") return;
        if (name === "end" && phase !== "reveal") return;
        if ((name === "pause" || name === "resume") && (phase === "lobby" || phase === "reveal" || phase === "ended")) return;
        const result = run(index, name);
        results.push({ index, name: g.name, ok: result.ok, error: result.ok ? undefined : result.error });
      });
      return results;
    },
    [run],
  );

  return {
    klass,
    started: Boolean(klass),
    apiFor,
    actAll,
    begin: (nickname: string, topicId: string | null, count: number) => commit(createPracticeClass(nickname, topicId, count)),
    reset: () => {
      setErrors({});
      commit(null);
    },
  };
}
