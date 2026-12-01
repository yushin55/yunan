"""Server-side role switcher selection. Only these rules and a server RNG decide; never AI.

1. Count every student's first preference per role.
2. The role with the most first preferences is the "most chosen role" (ties: random among tied).
3. Switchers are drawn at random from students whose first preference is that role.
4. A switcher receives a random role outside both of their own preferences.
5. Everyone else receives their first or second preference. To keep the table from
   piling onto one role, each takes whichever of the two currently has fewer holders
   (first preference on equal counts), processed in random order.
6. Every topic has exactly four roles and no role is held by more than two students
   (4~8 students → at most two per role). When both preferences are already full,
   other students are moved to their other preference to make room; only if that is
   impossible does the student get a role with room left (preferenceRank None).
"""
import random
from collections import Counter

ROLE_COUNT = 4
MAX_PER_ROLE = 2


class AssignmentError(ValueError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def assign_roles(role_ids: list[str], preferences: dict[str, tuple[str, str]], switcher_count: int, rng=None) -> dict:
    rng = rng or random.SystemRandom()
    if len(role_ids) != ROLE_COUNT:
        raise AssignmentError("role_count", f"주제의 역할이 {ROLE_COUNT}개가 아니라서 게임을 시작할 수 없어요.")
    if len(preferences) > ROLE_COUNT * MAX_PER_ROLE:
        raise AssignmentError("too_many_players", f"한 역할에 최대 {MAX_PER_ROLE}명이라 {ROLE_COUNT * MAX_PER_ROLE}명까지만 역할을 받을 수 있어요.")
    if not preferences:
        raise AssignmentError("no_players", "역할을 고른 학생이 없어요.")
    for uid, (first, second) in preferences.items():
        if first == second or first not in role_ids or second not in role_ids:
            raise AssignmentError("invalid_preferences", "모든 학생이 이 주제의 서로 다른 역할 두 개를 골라야 해요.")

    counts = Counter(first for first, _ in preferences.values())
    most = max(counts.values())
    tied = sorted(role for role, count in counts.items() if count == most)
    top_role = rng.choice(tied)
    candidates = sorted(uid for uid, (first, _) in preferences.items() if first == top_role)
    if len(candidates) < switcher_count:
        raise AssignmentError(
            "not_enough_candidates",
            f"가장 많이 선택된 1순위 역할을 고른 학생이 {switcher_count}명보다 적어서 전환자를 {switcher_count}명 뽑을 수 없어요. 전환자 수를 1명으로 바꿔 주세요.",
        )
    switchers = rng.sample(candidates, switcher_count)

    assignments = {}
    load = Counter()
    for uid in switchers:
        options = [role for role in role_ids if role not in preferences[uid] and load[role] < MAX_PER_ROLE]
        if not options:
            raise AssignmentError("no_unpreferred_role", "전환자에게 줄 수 있는, 본인이 고르지 않은 역할이 없어요. 주제의 역할 구성을 확인해 주세요.")
        role = rng.choice(options)
        load[role] += 1
        assignments[uid] = {"roleId": role, "isSwitcher": True, "preferenceRank": None}

    others = [uid for uid in sorted(preferences) if uid not in assignments]
    rng.shuffle(others)
    holders = {role: [] for role in role_ids}  # Non-switchers seated on one of their preferences.

    def seat(uid, role):
        rank = preferences[uid].index(role) + 1
        load[role] += 1
        holders[role].append(uid)
        assignments[uid] = {"roleId": role, "isSwitcher": False, "preferenceRank": rank}

    def make_room(role, visited):
        """Free one seat in a full role by moving a holder to their other preference (recursively)."""
        for uid in list(holders[role]):
            other = next(r for r in preferences[uid] if r != role)
            if other in visited:
                continue
            visited.add(other)
            if load[other] < MAX_PER_ROLE or make_room(other, visited):
                holders[role].remove(uid)
                load[role] -= 1
                seat(uid, other)
                return True
        return False

    unseated = []
    for uid in others:
        first, second = preferences[uid]
        open_roles = [r for r in (first, second) if load[r] < MAX_PER_ROLE]
        if open_roles:
            seat(uid, min(open_roles, key=lambda r: load[r]))  # min keeps first preference on ties.
            continue
        for role in (first, second):
            if make_room(role, {role}):
                seat(uid, role)
                break
        else:
            unseated.append(uid)
    for uid in unseated:
        role = rng.choice([r for r in role_ids if load[r] < MAX_PER_ROLE])
        load[role] += 1
        assignments[uid] = {"roleId": role, "isSwitcher": False, "preferenceRank": None}
    return {"assignments": assignments, "topRoleId": top_role, "tiedRoleIds": tied}
