import random
from collections import Counter

import pytest
from fastapi import HTTPException

from app.services.role_assignment import AssignmentError, assign_roles
from conftest import TEACHER, choose, open_room

ROLES = ["student_rep", "teacher", "parent", "counselor"]


def spec_example():
    # Three of six students pick "student_rep" first; one of them must become the switcher.
    return {
        "a": ("student_rep", "parent"), "b": ("student_rep", "teacher"), "c": ("student_rep", "counselor"),
        "d": ("parent", "teacher"), "e": ("teacher", "counselor"), "f": ("counselor", "parent"),
    }


def test_switcher_comes_from_students_with_most_chosen_first_preference():
    for seed in range(200):
        result = assign_roles(ROLES, spec_example(), 1, random.Random(seed))
        switchers = [uid for uid, a in result["assignments"].items() if a["isSwitcher"]]
        assert result["topRoleId"] == "student_rep"
        assert len(switchers) == 1 and switchers[0] in {"a", "b", "c"}


def test_switcher_gets_role_outside_both_preferences_and_others_get_one_of_theirs():
    rng = random.Random(1)
    for seed in range(300):
        prefs = {}
        for i in range(rng.randint(6, 8)):
            first, second = rng.sample(ROLES, 2)
            prefs[f"u{i}"] = (first, second)
        k = 1 if seed % 2 else 2
        try:
            result = assign_roles(ROLES, prefs, k, random.Random(seed))
        except AssignmentError as exc:
            assert exc.code == "not_enough_candidates" and k == 2
            continue
        assert sum(a["isSwitcher"] for a in result["assignments"].values()) == k
        for uid, assigned in result["assignments"].items():
            if assigned["isSwitcher"]:
                assert prefs[uid][0] == result["topRoleId"]
                assert assigned["roleId"] not in prefs[uid]
                assert assigned["roleId"] in ROLES
            elif assigned["preferenceRank"] is None:
                load = Counter(a["roleId"] for a in result["assignments"].values())
                assert all(load[r] == 2 for r in prefs[uid])  # Only when both picks were full.
            else:
                assert assigned["roleId"] in prefs[uid]
                assert assigned["preferenceRank"] == prefs[uid].index(assigned["roleId"]) + 1
        assert max(Counter(a["roleId"] for a in result["assignments"].values()).values()) <= 2


def test_example_second_preference_is_also_excluded_for_switcher():
    # The spec example: a switcher who picked student_rep then parent receives neither.
    prefs = spec_example()
    seen = set()
    for seed in range(300):
        result = assign_roles(ROLES, prefs, 1, random.Random(seed))
        uid = next(u for u, a in result["assignments"].items() if a["isSwitcher"])
        assert result["assignments"][uid]["roleId"] not in prefs[uid]
        seen.add(uid)
    assert seen == {"a", "b", "c"}  # Every candidate can be drawn.


def test_tied_most_chosen_roles_are_resolved_randomly_among_tied_roles():
    prefs = {"a": ("parent", "teacher"), "b": ("parent", "counselor"), "c": ("teacher", "parent"),
             "d": ("teacher", "counselor"), "e": ("counselor", "parent"), "f": ("student_rep", "parent")}
    tops = Counter()
    for seed in range(200):
        result = assign_roles(ROLES, prefs, 1, random.Random(seed))
        assert result["tiedRoleIds"] == ["parent", "teacher"]
        assert result["topRoleId"] in ("parent", "teacher")
        switcher = next(u for u, a in result["assignments"].items() if a["isSwitcher"])
        assert prefs[switcher][0] == result["topRoleId"]
        tops[result["topRoleId"]] += 1
    assert tops["parent"] > 20 and tops["teacher"] > 20


def test_two_switchers_need_two_candidates():
    prefs = {"a": ("parent", "teacher"), "b": ("teacher", "parent"), "c": ("counselor", "parent"), "d": ("student_rep", "parent")}
    with pytest.raises(AssignmentError) as error:
        assign_roles(ROLES, prefs, 2, random.Random(0))
    assert error.value.code == "not_enough_candidates"
    assert "1명으로" in error.value.message
    assert assign_roles(ROLES, prefs, 1, random.Random(0))  # One switcher still works.


def test_two_switchers_both_from_top_role():
    prefs = spec_example()
    for seed in range(100):
        result = assign_roles(ROLES, prefs, 2, random.Random(seed))
        switchers = {u for u, a in result["assignments"].items() if a["isSwitcher"]}
        assert len(switchers) == 2 and switchers <= {"a", "b", "c"}


def test_at_most_two_students_per_role():
    # Eight students, all wanting the same two roles: everyone still fits, two to a role.
    prefs = {f"u{i}": ("student_rep", "teacher") if i % 2 else ("teacher", "student_rep") for i in range(8)}
    for seed in range(200):
        result = assign_roles(ROLES, prefs, 1 + seed % 2, random.Random(seed))
        load = Counter(a["roleId"] for a in result["assignments"].values())
        assert set(load.values()) == {2} and len(load) == 4


def test_full_preferences_are_freed_by_moving_others_to_their_second_pick():
    # Without moving anyone, the last student would find student_rep and teacher both full.
    prefs = {"a": ("parent", "teacher"), "b": ("student_rep", "counselor"), "c": ("student_rep", "counselor"),
             "d": ("teacher", "counselor"), "e": ("teacher", "student_rep"), "f": ("student_rep", "teacher"),
             "g": ("counselor", "parent")}
    for seed in range(300):
        result = assign_roles(ROLES, prefs, 1, random.Random(seed))
        others = [a for a in result["assignments"].values() if not a["isSwitcher"]]
        assert all(a["preferenceRank"] in (1, 2) for a in others)
        assert max(Counter(a["roleId"] for a in result["assignments"].values()).values()) <= 2


def test_rejects_topics_without_exactly_four_roles_and_bad_preferences():
    for roles in (ROLES[:3], ROLES + ["extra"]):
        with pytest.raises(AssignmentError) as error:
            assign_roles(roles, {"a": ("student_rep", "parent")}, 1)
        assert error.value.code == "role_count"
    with pytest.raises(AssignmentError) as error:
        assign_roles(ROLES, {"a": ("student_rep", "unknown")}, 1)
    assert error.value.code == "invalid_preferences"


def test_service_blocks_start_and_explains_when_candidates_are_short(game, monkeypatch):
    service, _ = game
    rid, uids = open_room(service, switchers=2)
    choose(service, rid, {uid: (0, 1) for uid in uids})

    def short(*args, **kwargs):
        raise AssignmentError("not_enough_candidates", "전환자 수를 1명으로 바꿔 주세요.")

    monkeypatch.setattr("app.services.game.assign_roles", short)
    with pytest.raises(HTTPException) as error:
        service.action(rid, TEACHER, "start", {})
    assert error.value.status_code == 409 and "1명으로" in error.value.detail
    state = service.repository.read(rid)
    assert state["room"]["phase"] == "lobby"
    assert all(p["roleId"] is None for p in state["privatePlayers"].values())


def test_a_start_goes_on_with_one_switcher_when_two_cannot_be_drawn(game):
    service, _ = game
    rid, uids = open_room(service, count=4, switchers=2)
    # Four students, four different first preferences → only one candidate for two switchers.
    choose(service, rid, {uids[0]: (0, 1), uids[1]: (1, 2), uids[2]: (2, 3), uids[3]: (3, 0)})
    assert service.action(rid, TEACHER, "start", {})["room"]["phase"] == "role"
    state = service.repository.read(rid)
    assert state["room"]["settings"]["switcherCount"] == 1
    assert sum(p["isSwitcher"] for p in state["privatePlayers"].values()) == 1
