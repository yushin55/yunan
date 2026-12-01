// Offline copies of the server rules for the practice mode only. The real game always
// runs these on the server (backend/app/services/role_assignment.py, voting.py, moderation.py).
import type { Reveal } from "../../types/game";

export type Rng = () => number;
export const pick = <T,>(items: T[], rng: Rng) => items[Math.floor(rng() * items.length)];
export function shuffle<T>(items: T[], rng: Rng) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export interface Assigned {
  roleId: string;
  isSwitcher: boolean;
  preferenceRank: 1 | 2 | null;
}

/** Same rules as the server: switchers come from the most chosen first preference, and no role gets more than two students. */
export const MAX_PER_ROLE = 2;
export function assignRoles(roleIds: string[], prefs: Record<string, [string, string]>, switcherCount: number, rng: Rng) {
  const counts = new Map<string, number>();
  for (const [first] of Object.values(prefs)) counts.set(first, (counts.get(first) ?? 0) + 1);
  const most = Math.max(...counts.values());
  const tied = [...counts.keys()].filter((role) => counts.get(role) === most).sort();
  const topRole = pick(tied, rng);
  const candidates = Object.keys(prefs).filter((uid) => prefs[uid][0] === topRole);
  if (candidates.length < switcherCount) throw new Error("not_enough_candidates");
  const switchers = shuffle(candidates, rng).slice(0, switcherCount);
  const result: Record<string, Assigned> = {};
  const load = new Map<string, number>(roleIds.map((role) => [role, 0]));
  const has = (role: string) => load.get(role) ?? 0;
  for (const uid of switchers) {
    const options = roleIds.filter((role) => !prefs[uid].includes(role) && has(role) < MAX_PER_ROLE);
    const roleId = pick(options, rng);
    load.set(roleId, has(roleId) + 1);
    result[uid] = { roleId, isSwitcher: true, preferenceRank: null };
  }
  const holders = new Map<string, string[]>(roleIds.map((role) => [role, []]));
  const seat = (uid: string, roleId: string) => {
    load.set(roleId, has(roleId) + 1);
    holders.get(roleId)!.push(uid);
    result[uid] = { roleId, isSwitcher: false, preferenceRank: prefs[uid][0] === roleId ? 1 : 2 };
  };
  // Free a seat in a full role by moving a holder to their other preference (recursively).
  const makeRoom = (role: string, visited: Set<string>): boolean => {
    for (const uid of [...holders.get(role)!]) {
      const other = prefs[uid].find((r) => r !== role)!;
      if (visited.has(other)) continue;
      visited.add(other);
      if (has(other) < MAX_PER_ROLE || makeRoom(other, visited)) {
        holders.set(role, holders.get(role)!.filter((u) => u !== uid));
        load.set(role, has(role) - 1);
        seat(uid, other);
        return true;
      }
    }
    return false;
  };
  const unseated: string[] = [];
  for (const uid of shuffle(Object.keys(prefs).filter((u) => !(u in result)), rng)) {
    const [first, second] = prefs[uid];
    const open = [first, second].filter((role) => has(role) < MAX_PER_ROLE);
    if (open.length) seat(uid, open.length === 2 && has(second) < has(first) ? second : open[0]);
    else if (makeRoom(first, new Set([first]))) seat(uid, first);
    else if (makeRoom(second, new Set([second]))) seat(uid, second);
    else unseated.push(uid);
  }
  for (const uid of unseated) {
    const roleId = pick(roleIds.filter((role) => has(role) < MAX_PER_ROLE), rng);
    load.set(roleId, has(roleId) + 1);
    result[uid] = { roleId, isSwitcher: false, preferenceRank: null };
  }
  return result;
}

export function buildReveal(uids: string[], assigned: Record<string, Assigned>, votes: Record<string, string[]>, k: number): Reveal {
  const switchers = uids.filter((uid) => assigned[uid].isSwitcher);
  const tally = Object.fromEntries(uids.map((uid) => [uid, 0]));
  for (const targets of Object.values(votes)) for (const t of targets) tally[t] += 1;
  const counts = Object.values(tally).sort((a, b) => b - a);
  const boundary = counts[k - 1] ?? 0;
  const above = uids.filter((uid) => tally[uid] > boundary);
  const at = uids.filter((uid) => tally[uid] === boundary);
  const clean = boundary > 0 && above.length + at.length === k;
  const topVoted = clean ? [...above, ...at] : above;
  const tie = topVoted.length < k;
  const caught = switchers.filter((uid) => topVoted.includes(uid));
  const outcome: Reveal["outcome"] = !Object.keys(votes).length ? "no_votes" : tie ? "tie" : caught.length === k ? "found" : caught.length ? "partial" : "missed";
  return {
    switcherCount: k,
    switchers: switchers.map((uid) => ({ uid, roleId: assigned[uid].roleId })),
    tally: uids.map((uid) => ({ uid, votes: tally[uid] })).sort((a, b) => b.votes - a.votes),
    topVoted,
    tiedUids: clean || boundary === 0 ? [] : at,
    tie,
    outcome,
    ballots: uids.map((uid) => {
      const targets = votes[uid] ?? [];
      return { uid, voted: uid in votes, targets, correct: targets.filter((t) => switchers.includes(t)).length };
    }),
  };
}

/** As on the server (scoring.py): 4 points for each switcher named; a switcher who did not get the most votes, 4. */
export const VOTE_POINTS = { guess: 4, hide: 4 };
export function votePoints(reveal: Reveal) {
  const switchers = new Set(reveal.switchers.map((s) => s.uid));
  const named = new Set([...reveal.topVoted, ...reveal.tiedUids]);
  return reveal.ballots.map((b) => ({ uid: b.uid, guess: b.correct * VOTE_POINTS.guess, hide: switchers.has(b.uid) && !named.has(b.uid) ? VOTE_POINTS.hide : 0 }));
}

/** As on the server without the AI (hints.py, similar_to_hint): nearly one of the suggested questions as a whole. */
export function similarToHint(text: string, questions: string[]) {
  const pairs = (t: string) => {
    const s = t.replace(/[^0-9A-Za-z가-힣]/g, "");
    return Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2));
  };
  const said = pairs(text);
  if (said.length < 4) return false;
  return questions.some((q) => {
    const hint = pairs(q);
    if (!hint.length) return false;
    const count = (list: string[], p: string) => list.filter((x) => x === p).length;
    const common = [...new Set(hint)].reduce((sum, p) => sum + Math.min(count(said, p), count(hint, p)), 0);
    return (2 * common) / (said.length + hint.length) >= 0.6;
  });
}

/** As on the server when there is no AI to ask (moderation.py, looks_like_question). */
export function looksLikeQuestion(text: string) {
  if (/[?？]|궁금|여쭤|여쭙|질문(?:이|을|드|할|하|있)|(?:알려|설명해|말해|말씀해|얘기해|이야기해)\s*(?:줘|주세|주시|줄\s*수)/.test(text)) return true;
  const final = (ch: string) => (ch >= "가" && ch <= "힣" ? (ch.charCodeAt(0) - 0xac00) % 28 : 0);
  return text.split(/[.!…\n]+/).some((part) => {
    const s = part.replace(/[\s,~"'”’]+$/, "");
    if (/(?:나요|는가|은가|인가|던가|까요|는지요|을지요|건지요|뭐예요|뭐에요|뭐죠|뭔데요|왜요|어때요)$/.test(s)) return true;
    return ([["니까", 17], ["가요", 4], ["까", 8]] as const).some(([end, f]) => s.endsWith(end) && s.length > end.length && final(s[s.length - end.length - 1]) === f);
  });
}

type Category = "profanity" | "personal_attack" | "mockery";
const START = "(?<![가-힣ㄱ-ㅎA-Za-z])";
const SEP = "[\\d_*.\\-~!@#$%^&()+=]{0,2}";
const words = (...list: string[]) => list.map((w) => [...w].join(SEP)).join("|");
const RULES: [RegExp, Category][] = [
  [new RegExp(`ㅅㅂ|ㅆㅂ|ㅂㅅ|ㅄ|ㅈㄴ|ㅈㄹ|ㅅㄲ|좆|${START}(?:(?:${words("시발", "씨발", "씨팔", "시팔")})(?!점|역)|${words("병신", "개새끼", "새끼", "존나", "지랄", "느금", "니애미")})`), "profanity"],
  [new RegExp(`${START}(?:꺼져(?:라)?(?=\\s*[!~?.]*\\s*$|\\s*[!~])|닥쳐(?:라)?(?=[\\s!.~?]|$)|입\\s*닥|뒤져라|죽을래)`), "personal_attack"],
  [new RegExp(`${START}(?:너|니|넌|너는|니는|네가|니가|쟤|걔)(?=\\s|$).{0,12}?(?:바보|멍청|한심|무식|찐따|등신|머저리|쓰레기|돌대가리|노답|미친|또라이|수준\\s*낮)`), "personal_attack"],
  [new RegExp(`${START}(?:찐따|머저리|돌대가리|또라이|미친놈|등신)|ㅋㅋㅋ+\\s*(?:수준|어이없|한심)`), "mockery"],
];

/** Practice only: the clear-cut rules. The real game also asks the AI on the server. */
export function practiceCheck(text: string) {
  for (const [pattern, category] of RULES) {
    const match = text.match(pattern);
    if (match) return { category, excerpt: match[0].slice(0, 30) };
  }
  return null;
}
