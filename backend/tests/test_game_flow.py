import pytest
from fastapi import HTTPException

from app.repositories.topics import load_topics
from app.services.phase_engine import PHASES
from conftest import STUDENTS, TEACHER, choose, expire, open_room, role_ids, started_room, to_phase


def test_complete_game_runs_in_order_and_ends_at_the_reveal(game):
    service, _ = game
    rid, uids = started_room(service)
    seen = ["lobby"]
    state = service.repository.read(rid)
    assert state["room"]["phase"] == "role"
    seen.append("role")
    for uid in uids:
        service.action(rid, uid, "confirm-role", {})
    assert service.repository.read(rid)["room"]["phase"] == "statement"
    seen.append("statement")
    service.transcriber = lambda audio, mime: "제 역할의 입장에서 말합니다."
    for uid in uids:
        version = service.action(rid, uid, "mic-on", {"kind": "statement"})["room"]["phaseVersion"]
        assert service.speech(rid, uid, {"audio": "QUJD", "mimeType": "audio/wav", "phaseVersion": version})["speech"] == "published"
        service.action(rid, uid, "end-turn", {})
    assert service.repository.read(rid)["room"]["turn"]["stage"] == "qa"
    service.action(rid, TEACHER, "next", {})
    state = service.repository.read(rid)
    assert state["room"]["phase"] == "event"
    seen.append("event")
    assert state["host"]["event"]["title"] and state["room"]["event"] == state["host"]["event"]  # Shared with everyone, switchers too.
    assert [line["uid"] for line in state["rounds"]["transcript"]] == uids  # Seat order.
    service.action(rid, TEACHER, "next", {})
    assert service.repository.read(rid)["room"]["phase"] == "deduce"
    seen.append("deduce")
    service.action(rid, TEACHER, "next", {})
    seen.append("vote")
    state = service.repository.read(rid)
    switcher = next(u for u, p in state["privatePlayers"].items() if p["isSwitcher"])
    for uid in uids:
        target = switcher if uid != switcher else next(u for u in uids if u != switcher)
        service.action(rid, uid, "vote", {"targets": [target]})
    assert service.repository.read(rid)["room"]["phase"] == "vote"  # Votes can still change.
    service.action(rid, TEACHER, "next", {})
    state = service.repository.read(rid)
    assert state["room"]["phase"] == "reveal"
    seen.append("reveal")
    reveal = state["rounds"]["reveal"]
    assert reveal["switchers"][0]["uid"] == switcher and reveal["outcome"] == "found"
    assert state["room"]["event"]["title"]  # Everyone sees the event card with the result.
    service.action(rid, TEACHER, "end", {})
    seen.append("ended")
    assert seen == PHASES
    assert service.repository.read(rid)["room"]["phase"] == "ended"
    with pytest.raises(HTTPException):
        service.action(rid, TEACHER, "next", {})


def test_teacher_picks_any_of_six_topics_or_a_random_one(game):
    service, _ = game
    ids = {t["topicId"] for t in load_topics()}
    for topic_id in ids:
        room = service.create(TEACHER, {"topicId": topic_id})["room"]
        assert room["topicId"] == topic_id and "events" not in room["topic"]
    randoms = {service.create(TEACHER, {"randomTopic": True})["room"]["topicId"] for _ in range(60)}
    assert randoms <= ids and len(randoms) > 1
    with pytest.raises(HTTPException):
        service.create(TEACHER, {"topicId": "made_up_topic"})


def test_changing_topic_in_lobby_clears_role_preferences(game):
    service, _ = game
    rid, uids = open_room(service)
    choose(service, rid, {uids[0]: (0, 1)})
    before = service.repository.read(rid)["room"]["topicId"]
    room = service.action(rid, TEACHER, "settings", {"randomTopic": True})["room"]
    assert room["topicId"] != before
    state = service.repository.read(rid)
    assert state["privatePlayers"][uids[0]]["preferences"] is None
    assert state["participants"][uids[0]]["prefsDone"] is False
    assert state["host"]["teacherGuide"] == next(t for t in load_topics() if t["topicId"] == room["topicId"])["teacherGuide"]


def test_the_teacher_can_start_with_any_number_once_everyone_has_picked(game):
    service, _ = game
    for count in (1, 2, 3, 8):
        rid, uids = open_room(service, count=count, switchers=2)
        choose(service, rid, {uid: (0, 1) for uid in uids[1:]})
        with pytest.raises(HTTPException) as error:
            service.action(rid, TEACHER, "start", {})
        assert "선호 역할" in error.value.detail  # Roles are never drawn for someone who has not picked.
        choose(service, rid, {uids[0]: (0, 1)})
        assert service.action(rid, TEACHER, "start", {})["room"]["phase"] == "role"
        state = service.repository.read(rid)
        switchers = sum(p["isSwitcher"] for p in state["privatePlayers"].values())
        assert switchers == state["room"]["settings"]["switcherCount"] and 1 <= switchers <= max(1, count - 1)
    rid, _ = open_room(service, count=0)
    with pytest.raises(HTTPException) as error:
        service.action(rid, TEACHER, "start", {})
    assert "들어온 학생이 없어요" in error.value.detail


def test_students_say_they_are_ready_before_the_videos(client, game):
    service, _ = game
    api, actor = client
    rid, uids = open_room(service, count=4)
    actor[0] = uids[0]
    assert api.post(f"/api/rooms/{rid}/ready", json={}).json()["participants"][0]["ready"] is True
    assert [p["ready"] for p in service.read(rid, TEACHER)["participants"]] == [True, False, False, False]  # Everyone in the room sees it.
    assert api.post(f"/api/rooms/{rid}/ready", json={"ready": False}).json()["participants"][0]["ready"] is False
    actor[0] = TEACHER
    assert api.post(f"/api/rooms/{rid}/ready", json={}).status_code == 403
    choose(service, rid, {uid: (0, 1) for uid in uids})
    service.action(rid, TEACHER, "start", {})
    service.action(rid, uids[0], "ready", {"ready": True})  # Too late to matter, and harmless.
    assert service.repository.read(rid)["participants"][uids[0]]["ready"] is False


def test_four_to_eight_students_start_by_themselves(game):
    service, clock = game
    for count, started in ((3, False), (4, True), (8, True)):
        rid, uids = open_room(service, count=count)
        choose(service, rid, {uid: (0, 1) for uid in uids})
        assert bool(service.repository.read(rid)["room"]["phaseEndsAt"]) is started
    with pytest.raises(HTTPException) as error:
        service.join("late", {"nickname": "아홉번째", "code": service.repository.read(rid)["room"]["code"]})
    assert "최대 8명" in error.value.detail


@pytest.mark.parametrize("phase", ["lobby", "role", "statement", "event", "deduce", "vote"])
@pytest.mark.parametrize("paused", [False, True])
def test_the_teacher_can_end_at_any_moment_and_only_questions_and_answers_count(game, phase, paused):
    service, _ = game
    rid, uids = open_room(service) if phase == "lobby" else started_room(service)
    if phase not in ("lobby", "role"):
        to_phase(service, rid, phase)
    if phase == "event":
        service.transcriber = lambda audio, mime: "그렇게 생각한 이유가 무엇인가요?"
        version = service.action(rid, uids[0], "mic-on", {"kind": "question"})["room"]["phaseVersion"]
        service.speech(rid, uids[0], {"audio": "QUJD", "mimeType": "audio/wav", "phaseVersion": version})
    if phase == "vote":
        private = service.repository.read(rid)["privatePlayers"]
        switcher = next(u for u in uids if private[u]["isSwitcher"])
        service.action(rid, next(u for u in uids if u != switcher), "vote", {"targets": [switcher]})
    if paused:
        service.action(rid, TEACHER, "pause", {})
    service.action(rid, TEACHER, "end", {})
    service.action(rid, TEACHER, "end", {})  # A second press changes nothing.
    state = service.repository.read(rid)
    assert state["room"]["phase"] == "ended" and state["room"]["endedAt"] and not state["room"]["paused"]
    assert not state["rounds"].get("reveal")
    points = {uid: p["points"] for uid, p in state["participants"].items()}
    assert points == {uid: 1 if phase == "event" and uid == uids[0] else 0 for uid in uids}
    assert all(p["score"]["guess"] == p["score"]["hide"] == 0 for p in state["participants"].values())


def test_preferences_must_be_two_different_roles_of_this_topic(client, game):
    service, _ = game
    api, actor = client
    rid, uids = open_room(service)
    roles = role_ids(service, rid)
    actor[0] = uids[0]
    assert api.post(f"/api/rooms/{rid}/preferences", json={"first": roles[0], "second": roles[0]}).status_code == 422
    assert api.post(f"/api/rooms/{rid}/preferences", json={"first": roles[0], "second": "other_topic_role"}).status_code == 422
    assert api.post(f"/api/rooms/{rid}/preferences", json={"first": roles[0], "second": roles[1]}).status_code == 200


def test_only_the_teacher_runs_the_game_and_only_students_play(client, game):
    service, _ = game
    api, actor = client
    rid, uids = open_room(service)
    choose(service, rid, {uid: (0, 1) for uid in uids})
    actor[0] = uids[0]
    for path, body in [("start", {}), ("pause", {}), ("next", {}), ("settings", {"switcherCount": 2}), ("kick", {"targetUid": uids[1]}), ("review", {"entryId": "m1", "decision": "approve"})]:
        assert api.post(f"/api/rooms/{rid}/{path}", json=body).status_code == 403, path
    actor[0] = TEACHER
    assert api.post(f"/api/rooms/{rid}/preferences", json={"first": role_ids(service, rid)[0], "second": role_ids(service, rid)[1]}).status_code == 403
    assert api.post(f"/api/rooms/{rid}/start", json={}).status_code == 200
    assert api.post(f"/api/rooms/{rid}/end-turn", json={}).status_code == 403
    code = service.repository.read(rid)["room"]["code"]
    assert api.post("/api/rooms/join", json={"nickname": "선생님", "code": code}).status_code == 409


def test_reconnect_keeps_role_and_start_never_redraws(game):
    service, _ = game
    rid, uids = started_room(service)
    before = service.repository.read(rid)
    roles = {uid: p["roleId"] for uid, p in before["privatePlayers"].items()}
    service.action(rid, TEACHER, "start", {})  # Retried start.
    for uid in uids:
        again = service.join(uid, {"nickname": "다른이름", "code": before["room"]["code"]})
        assert again["me"]["roleId"] == roles[uid]
        assert again["room"]["phase"] == "role"
        assert again["me"]["isSwitcher"] == before["privatePlayers"][uid]["isSwitcher"]
    after = service.repository.read(rid)
    assert {uid: p["roleId"] for uid, p in after["privatePlayers"].items()} == roles
    assert after["participants"][uids[0]]["nickname"] == "학생0"
    with pytest.raises(HTTPException):
        service.join("newcomer", {"nickname": "새학생", "code": before["room"]["code"]})


def test_timeouts_never_stall_the_game(game):
    service, clock = game
    rid, uids = started_room(service)
    expire(service, clock, rid)  # Nobody confirmed the role.
    while service.repository.read(rid)["room"]["phase"] != "vote":  # Nobody spoke; every turn just runs out.
        expire(service, clock, rid)
    service.action(rid, uids[0], "vote", {"targets": [uids[1]]})
    state = expire(service, clock, rid)
    assert state["room"]["phase"] == "reveal"
    ballots = {b["uid"]: b for b in state["rounds"]["reveal"]["ballots"]}
    assert ballots[uids[0]]["voted"] and not ballots[uids[1]]["voted"]


def test_teacher_can_tune_phase_seconds_and_remove_students_in_lobby(game):
    service, clock = game
    rid, uids = open_room(service, count=7)
    service.action(rid, TEACHER, "settings", {"phaseSeconds": {"statement": 60}})
    with pytest.raises(HTTPException):
        service.action(rid, TEACHER, "settings", {"phaseSeconds": {"statement": 5}})
    service.action(rid, TEACHER, "kick", {"targetUid": uids[3]})
    state = service.repository.read(rid)
    assert uids[3] not in state["participants"] and uids[3] not in state["privatePlayers"]
    assert sorted(p["seat"] for p in state["participants"].values()) == list(range(6))
    rest = [u for u in uids if u != uids[3]]
    choose(service, rid, {uid: (0, 1) for uid in rest})
    service.action(rid, TEACHER, "start", {})
    to_phase(service, rid, "statement")
    assert service.repository.read(rid)["room"]["phaseEndsAt"] == clock[0] + 60_000
    with pytest.raises(HTTPException):
        service.action(rid, TEACHER, "kick", {"targetUid": rest[0]})


def test_a_student_on_a_kakao_signed_in_device_can_be_voted_for(client, game):
    service, _ = game
    api, actor = client
    rid, uids = open_room(service, count=3)
    service.join("kakao:4242", {"nickname": "카카오학생", "code": service.repository.read(rid)["room"]["code"]})
    choose(service, rid, {uid: (0, 1) for uid in [*uids, "kakao:4242"]})
    service.action(rid, TEACHER, "start", {})
    to_phase(service, rid, "vote")
    actor[0] = uids[0]
    assert api.post(f"/api/rooms/{rid}/vote", json={"targets": ["kakao:4242"]}).status_code == 200
    assert service.repository.read(rid)["votes"][uids[0]] == ["kakao:4242"]


def test_vote_rules(game):
    service, _ = game
    rid, uids = started_room(service)
    to_phase(service, rid, "vote")
    for targets in ([uids[0]], [uids[1], uids[2]], []):
        with pytest.raises(HTTPException):
            service.action(rid, uids[0], "vote", {"targets": targets})
    with pytest.raises(HTTPException):
        service.action(rid, uids[0], "vote", {"targets": [TEACHER]})
    service.action(rid, uids[0], "vote", {"targets": [uids[1]]})
    service.action(rid, uids[0], "vote", {"targets": [uids[1]]})  # Idempotent retry.
    service.action(rid, uids[0], "vote", {"targets": [uids[2]]})  # Changed mind.
    state = service.repository.read(rid)
    assert state["votes"][uids[0]] == [uids[2]] and state["participants"][uids[0]]["submitted"].count("vote") == 1
    service.action(rid, TEACHER, "next", {})
    service.action(rid, uids[0], "vote", {"targets": [uids[2]]})  # A late retry is harmless.
    with pytest.raises(HTTPException):
        service.action(rid, uids[0], "vote", {"targets": [uids[3]]})  # But the vote is closed.


def test_two_switchers_two_distinct_votes(game):
    service, _ = game
    prefs = {uid: (0, 1) if i < 4 else (2, 3) for i, uid in enumerate(STUDENTS[:6])}
    rid, uids = started_room(service, switchers=2, prefs=prefs)
    state = service.repository.read(rid)
    switchers = sorted(u for u, p in state["privatePlayers"].items() if p["isSwitcher"])
    assert len(switchers) == 2 and all(prefs[u][0] == 0 for u in switchers)
    to_phase(service, rid, "vote")
    with pytest.raises(HTTPException):
        service.action(rid, uids[0], "vote", {"targets": [uids[1]]})
    for uid in uids:
        others = [u for u in switchers if u != uid] + [u for u in uids if u != uid and u not in switchers]
        service.action(rid, uid, "vote", {"targets": others[:2]})
    service.action(rid, TEACHER, "next", {})
    reveal = service.repository.read(rid)["rounds"]["reveal"]
    assert sorted(s["uid"] for s in reveal["switchers"]) == switchers
    assert reveal["switcherCount"] == 2


def test_vote_tie_is_reported_without_inventing_a_winner(game):
    service, _ = game
    rid, uids = started_room(service)
    to_phase(service, rid, "vote")
    # Three votes each for uids[0] and uids[1].
    plan = {uids[0]: uids[1], uids[1]: uids[0], uids[2]: uids[0], uids[3]: uids[1], uids[4]: uids[0], uids[5]: uids[1]}
    for voter, target in plan.items():
        service.action(rid, voter, "vote", {"targets": [target]})
    service.action(rid, TEACHER, "next", {})
    reveal = service.repository.read(rid)["rounds"]["reveal"]
    assert reveal["tie"] is True and reveal["outcome"] == "tie"
    assert reveal["topVoted"] == [] and sorted(reveal["tiedUids"]) == sorted(uids[:2])


def _vote_and_reveal(service, rid, plan):
    for voter, target in plan.items():
        service.action(rid, voter, "vote", {"targets": [target]})
    service.action(rid, TEACHER, "next", {})
    state = service.repository.read(rid)
    return state, {uid: p["score"] for uid, p in state["participants"].items()}


def test_who_named_the_switcher_gets_4_and_a_found_switcher_gets_nothing(game):
    service, _ = game
    rid, uids = started_room(service)
    switcher = next(u for u, p in service.repository.read(rid)["privatePlayers"].items() if p["isSwitcher"])
    other = next(u for u in uids if u != switcher)
    to_phase(service, rid, "vote")
    # Everyone but the switcher names the switcher; the switcher names someone else.
    state, score = _vote_and_reveal(service, rid, {u: (other if u == switcher else switcher) for u in uids})
    for uid in uids:
        assert score[uid]["guess"] == (0 if uid == switcher else 4)
        assert score[uid]["hide"] == 0
        assert state["participants"][uid]["points"] == sum(score[uid].values())
    assert state["rounds"]["reveal"]["outcome"] == "found"


def test_a_switcher_without_the_most_votes_gets_4(game):
    service, _ = game
    rid, uids = started_room(service)
    switcher = next(u for u, p in service.repository.read(rid)["privatePlayers"].items() if p["isSwitcher"])
    decoy, helper = [u for u in uids if u != switcher][:2]
    to_phase(service, rid, "vote")
    plan = {u: (helper if u == decoy else decoy) for u in uids}
    plan[helper] = switcher  # One right guess; the decoy still has the most votes.
    state, score = _vote_and_reveal(service, rid, plan)
    assert score[switcher]["hide"] == 4 and score[helper]["guess"] == 4
    assert all(score[u]["guess"] == 0 for u in uids if u != helper)
    assert state["participants"][switcher]["points"] == 4


def test_a_switcher_tied_for_the_most_votes_did_get_the_most(game):
    service, _ = game
    rid, uids = started_room(service)
    switcher = next(u for u, p in service.repository.read(rid)["privatePlayers"].items() if p["isSwitcher"])
    rest = [u for u in uids if u != switcher]
    to_phase(service, rid, "vote")
    # Three for the switcher, three for rest[0].
    plan = {switcher: rest[0], rest[0]: switcher, rest[1]: switcher, rest[2]: switcher, rest[3]: rest[0], rest[4]: rest[0]}
    state, score = _vote_and_reveal(service, rid, plan)
    assert state["rounds"]["reveal"]["tie"] is True
    assert score[switcher]["hide"] == 0
    assert [score[u]["guess"] for u in (rest[0], rest[1], rest[2])] == [4, 4, 4]


def test_questions_and_answers_keep_their_points_after_the_reveal(game):
    service, clock = game
    rid, uids = started_room(service)
    to_phase(service, rid, "event")
    service.action(rid, uids[0], "mic-on", {"kind": "question"})
    service.add_line(rid, TEACHER, {"text": "질문이에요"})
    service.action(rid, uids[0], "mic-off", {})
    to_phase(service, rid, "vote")
    state, score = _vote_and_reveal(service, rid, {})
    assert score[uids[0]]["question"] == 1


def test_no_hidden_opinion_step_after_the_reveal(game):
    service, _ = game
    rid, uids = started_room(service)
    to_phase(service, rid, "reveal")
    state = service.action(rid, TEACHER, "end", {})
    assert state["room"]["phase"] == "ended"
    # Game points (questions, answers, the vote) are part of the game; a grade of real opinions is not.
    for forbidden in ("reflection", "results", "initialPosition", "finalOpinion", "ratings"):
        assert forbidden not in str(service.repository.read(rid))


def test_starts_by_itself_3_seconds_after_everyone_picked(game):
    service, clock = game
    rid, uids = open_room(service)
    choose(service, rid, {uid: (0, 1) for uid in uids[:-1]})
    assert service.repository.read(rid)["room"]["phaseEndsAt"] is None
    choose(service, rid, {uids[-1]: (0, 1)})
    ends = service.repository.read(rid)["room"]["phaseEndsAt"]
    assert ends == clock[0] + 3000
    clock[0] = ends - 1
    assert service.action(rid, uids[0], "sync", {})["room"]["phase"] == "lobby"  # Not yet.
    clock[0] = ends
    assert service.action(rid, uids[0], "sync", {})["room"]["phase"] == "role"  # Teacher's screen not needed.


def test_auto_start_is_called_off_when_the_table_changes(game):
    service, clock = game
    rid, uids = open_room(service, count=7)
    choose(service, rid, {uid: (0, 1) for uid in uids})
    assert service.repository.read(rid)["room"]["phaseEndsAt"]
    service.action(rid, TEACHER, "settings", {"randomTopic": True})  # New topic clears every pick.
    assert service.repository.read(rid)["room"]["phaseEndsAt"] is None
    choose(service, rid, {uid: (0, 1) for uid in uids})
    service.action(rid, TEACHER, "kick", {"targetUid": uids[0]})  # Still six, all picked: still on.
    assert service.repository.read(rid)["room"]["phaseEndsAt"]
    service.join(STUDENTS[7], {"nickname": "새학생", "code": service.repository.read(rid)["room"]["code"]})
    assert service.repository.read(rid)["room"]["phaseEndsAt"] is None  # The newcomer has not picked.


def test_teacher_moves_the_whole_class_through_the_videos(game, client):
    service, clock = game
    rid, uids = open_room(service)
    assert service.repository.read(rid)["room"]["intro"] == {"step": "waiting", "startedAt": None}
    room = service.action(rid, TEACHER, "intro", {"step": "briefing"})["room"]
    assert room["intro"] == {"step": "briefing", "startedAt": clock[0]}  # Every screen plays from this moment.
    with pytest.raises(HTTPException) as refused:
        service.action(rid, uids[0], "intro", {"step": "roles"})
    assert refused.value.status_code == 403  # Students cannot skip ahead.
    http, actor = client
    actor[0] = TEACHER
    assert http.post(f"/api/rooms/{rid}/intro", json={"step": "skip"}).status_code == 422
    # The teacher seeks, pauses or skips within the video: every screen goes to the same second.
    started = clock[0]
    clock[0] += 4000
    moved = service.action(rid, TEACHER, "intro", {"step": "briefing", "at": 30.5, "paused": False})["room"]["intro"]
    assert moved == {"step": "briefing", "startedAt": clock[0] - 30500, "run": started, "pausedAt": None}
    paused = service.action(rid, TEACHER, "intro", {"step": "briefing", "at": 31, "paused": True})["room"]["intro"]
    assert paused["pausedAt"] == 31 and paused["run"] == started  # The teacher's own player keeps going.
    with pytest.raises(HTTPException) as stale:
        service.action(rid, TEACHER, "intro", {"step": "rules", "at": 3, "paused": False})
    assert stale.value.status_code == 409  # A seek from a video that is no longer on.
    assert http.post(f"/api/rooms/{rid}/intro", json={"step": "roles", "at": 3}).status_code == 422
    assert http.post(f"/api/rooms/{rid}/intro", json={"step": "briefing", "at": -1}).status_code == 422
    restarted = service.action(rid, TEACHER, "intro", {"step": "briefing"})["room"]["intro"]
    assert restarted == {"step": "briefing", "startedAt": clock[0]}  # Starting a step again plays it from the top.
    clock[0] += 5000
    assert service.action(rid, TEACHER, "intro", {"step": "roles"})["room"]["intro"]["step"] == "roles"
    # A new topic means a new briefing: back to waiting.
    other = next(t["topicId"] for t in load_topics() if t["topicId"] != service.repository.read(rid)["room"]["topicId"])
    assert service.action(rid, TEACHER, "settings", {"topicId": other})["room"]["intro"]["step"] == "waiting"
    choose(service, rid, {uid: (0, 1) for uid in uids})
    service.action(rid, TEACHER, "start", {})
    with pytest.raises(HTTPException) as late:
        service.action(rid, TEACHER, "intro", {"step": "briefing"})
    assert late.value.status_code == 409
