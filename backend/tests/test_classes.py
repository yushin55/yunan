"""Several groups in one lesson, points for speaking, and writing instead of recording."""
import base64
import threading

import pytest
from fastapi import HTTPException

from app.services.classes import ClassService
from app.services.moderation import Moderator
from conftest import TEACHER, to_phase

AUDIO = base64.b64encode(b"RIFF....WAVE").decode()
PUPILS = [f"p{i}" for i in range(40)]


def classes(service):
    return ClassService(service)


def open_class(service, groups=3, students=0, **settings):
    body = classes(service).create(TEACHER, {"topicId": "smartphone_class", "groups": groups, **settings})
    code = body["class"]["code"]
    for i in range(students):
        classes(service).join(PUPILS[i], {"nickname": f"학생{i}", "code": code})
    return body["class"], code


def rooms_of(service, record):
    return [service.repository.read(g["roomId"]) for g in record["groups"]]


def ready(service, record):
    """Everyone in every group picks two roles; each group then starts by itself."""
    for state in rooms_of(service, record):
        roles = [r["id"] for r in state["room"]["topic"]["roles"]]
        for uid in state["participants"]:
            service.action(state["room"]["roomId"], uid, "preferences", {"first": roles[0], "second": roles[1]})


# ── Classes ──────────────────────────────────────────────────────────────────
def test_a_class_is_one_room_per_group_with_the_same_topic_and_settings(game):
    service, _ = game
    record, code = open_class(service, groups=4, switcherCount=2, micSeconds=45, capture="typed")
    assert len(record["groups"]) == 4 and [g["name"] for g in record["groups"]] == ["1모둠", "2모둠", "3모둠", "4모둠"]
    states = rooms_of(service, record)
    assert len({s["room"]["roomId"] for s in states}) == len({s["room"]["code"] for s in states}) == 4
    for i, state in enumerate(states):
        room = state["room"]
        assert room["topicId"] == "smartphone_class" and room["hostUid"] == TEACHER
        assert room["settings"]["switcherCount"] == 2 and room["settings"]["micSeconds"] == 45 and room["settings"]["capture"] == "typed"
        assert room["group"] == {"classId": record["classId"], "classCode": code, "index": i, "name": f"{i + 1}모둠"}


def test_a_random_topic_is_drawn_once_for_the_whole_class(game):
    service, _ = game
    body = classes(service).create(TEACHER, {"randomTopic": True, "groups": 5})
    assert len({s["room"]["topicId"] for s in rooms_of(service, body["class"])}) == 1


def test_group_count_is_bounded(client):
    api, _ = client
    for groups in (1, 9):
        assert api.post("/api/classes", json={"topicId": "smartphone_class", "groups": groups}).status_code == 422
    assert api.post("/api/classes", json={"topicId": "smartphone_class", "groups": 2}).status_code == 200


def test_students_without_a_group_are_spread_evenly_and_can_pick_one(game):
    service, _ = game
    record, code = open_class(service, groups=3, students=22)
    assert sorted(len(s["participants"]) for s in rooms_of(service, record)) == [7, 7, 8]
    # A chosen group is respected; a full one says so.
    state = rooms_of(service, record)
    full = next(i for i, s in enumerate(state) if len(s["participants"]) == 8)
    with pytest.raises(HTTPException) as error:
        classes(service).join("late", {"nickname": "늦은학생", "code": code, "group": full})
    assert error.value.status_code == 409
    joined = classes(service).join("late", {"nickname": "늦은학생", "code": code, "group": (full + 1) % 3})
    assert joined["room"]["group"]["index"] == (full + 1) % 3


def test_a_student_comes_back_to_their_own_group_and_names_are_unique_in_the_class(game):
    service, _ = game
    record, code = open_class(service, groups=2)
    first = classes(service).join("a", {"nickname": "민준", "code": code, "group": 1})
    again = classes(service).join("a", {"nickname": "민준", "code": code, "group": 0})
    assert first["room"]["roomId"] == again["room"]["roomId"] == record["groups"][1]["roomId"]
    with pytest.raises(HTTPException) as error:
        classes(service).join("b", {"nickname": "민준", "code": code, "group": 0})
    assert error.value.status_code == 409
    with pytest.raises(HTTPException) as error:
        classes(service).join(TEACHER, {"nickname": "선생님", "code": code})
    assert error.value.status_code == 409
    looked = classes(service).lookup("a", code)
    assert looked["joined"] == 1 and [g["count"] for g in looked["groups"]] == [0, 1]
    assert "roomId" not in looked["groups"][0] and "code" not in looked["groups"][0]


def test_no_room_left_when_every_group_is_full_or_started(game):
    service, _ = game
    record, code = open_class(service, groups=2, students=16)
    with pytest.raises(HTTPException) as error:
        classes(service).join("extra", {"nickname": "추가", "code": code})
    assert error.value.status_code == 409


def test_thirty_students_join_at_once_without_losing_anyone(game):
    """The in-memory stand-in for a classroom of 30 pressing 입장 together (test_emulator_classroom.py
    does the same against real Firestore transactions)."""
    service, _ = game
    record, code = open_class(service, groups=4)
    errors = []

    def go(i):
        try:
            classes(service).join(PUPILS[i], {"nickname": f"학생{i}", "code": code})
        except HTTPException as exc:
            errors.append(exc.detail)

    threads = [threading.Thread(target=go, args=(i,)) for i in range(30)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert not errors
    counts = [len(s["participants"]) for s in rooms_of(service, record)]
    assert sum(counts) == 30 and max(counts) <= 8 and min(counts) >= 6


def test_only_the_teacher_reads_or_runs_the_class(client, game):
    service, _ = game
    api, actor = client
    record, code = open_class(service, groups=2, students=2)
    actor[0] = PUPILS[0]
    assert api.get(f"/api/classes/{record['classId']}").status_code == 403
    assert api.post(f"/api/classes/{record['classId']}/action", json={"action": "pause"}).status_code == 403
    assert api.post("/api/classes", json={"topicId": "smartphone_class", "groups": 2}).status_code == 200  # current_teacher is stubbed in tests
    actor[0] = TEACHER
    body = api.get(f"/api/classes/{record['classId']}").json()
    assert [g["count"] for g in body["groups"]] == [1, 1]


def test_one_control_reaches_every_group_and_each_reports_for_itself(game):
    service, clock = game
    record, _ = open_class(service, groups=3, students=20)
    body = classes(service).action(record["classId"], TEACHER, {"action": "intro", "step": "roles"})
    assert all(r["ok"] for r in body["results"])
    assert {s["room"]["intro"]["step"] for s in rooms_of(service, record)} == {"roles"}
    # The teacher's player moves every group's video: a seek, a pause, a skip.
    classes(service).action(record["classId"], TEACHER, {"action": "intro", "step": "briefing"})
    classes(service).action(record["classId"], TEACHER, {"action": "intro", "step": "briefing", "at": 30.0, "paused": True})
    assert {(s["room"]["intro"]["pausedAt"], s["room"]["intro"]["startedAt"]) for s in rooms_of(service, record)} == {(30.0, clock[0] - 30_000)}
    ready(service, record)
    body = classes(service).action(record["classId"], TEACHER, {"action": "start"})
    assert all(r["ok"] for r in body["results"])
    assert {s["room"]["phase"] for s in rooms_of(service, record)} == {"role"}
    classes(service).action(record["classId"], TEACHER, {"action": "pause"})
    assert all(s["room"]["paused"] for s in rooms_of(service, record))
    classes(service).action(record["classId"], TEACHER, {"action": "resume"})
    assert not any(s["room"]["paused"] for s in rooms_of(service, record))
    # The teacher can end every group at any moment.
    body = classes(service).action(record["classId"], TEACHER, {"action": "end"})
    assert all(r["ok"] for r in body["results"])
    assert {s["room"]["phase"] for s in rooms_of(service, record)} == {"ended"}


def test_a_group_that_cannot_start_does_not_hold_the_others_back(game):
    service, _ = game
    record, code = open_class(service, groups=2)
    for i in range(6):
        classes(service).join(PUPILS[i], {"nickname": f"학생{i}", "code": code, "group": 0})
    ready(service, record)
    results = classes(service).action(record["classId"], TEACHER, {"action": "start"})["results"]
    assert results[0]["ok"] and not results[1]["ok"] and "들어온 학생이 없어요" in results[1]["error"]


# ── Groups are independent: their own microphone and record ─────────────────
def started_class(service, groups=2, per_group=6):
    record, code = open_class(service, groups=groups)
    for g in range(groups):
        for i in range(per_group):
            n = g * per_group + i
            classes(service).join(PUPILS[n], {"nickname": f"학생{n}", "code": code, "group": g})
    ready(service, record)
    classes(service).action(record["classId"], TEACHER, {"action": "start"})
    return record


def test_every_group_has_its_own_microphone_and_record(game):
    service, _ = game
    record = started_class(service)
    rooms = [g["roomId"] for g in record["groups"]]
    for rid in rooms:
        to_phase(service, rid, "event")
    a = [u for u in service.repository.read(rooms[0])["participants"]]
    b = [u for u in service.repository.read(rooms[1])["participants"]]
    # Both groups talk at the same moment: one microphone each, not one for the whole class.
    service.action(rooms[0], a[0], "mic-on", {"kind": "question"})
    service.action(rooms[1], b[0], "mic-on", {"kind": "question"})
    assert service.repository.read(rooms[0])["room"]["floor"]["uid"] == a[0]
    assert service.repository.read(rooms[1])["room"]["floor"]["uid"] == b[0]
    # Inside a group it is still one at a time.
    with pytest.raises(HTTPException):
        service.action(rooms[0], a[1], "mic-on", {"kind": "answer"})
    # Clips from both groups, sent side by side, land in their own group's record only.
    texts = {rooms[0]: "1모둠 질문", rooms[1]: "2모둠 질문"}
    speaker = {rooms[0]: a[0], rooms[1]: b[0]}

    def send(rid):
        version = service.repository.read(rid)["room"]["floor"]["version"]
        service.transcriber = lambda audio, mime: texts[rid]
        service.speech(rid, speaker[rid], {"audio": AUDIO, "mimeType": "audio/wav", "phaseVersion": version})

    for rid in rooms:
        send(rid)
    for rid in rooms:
        lines = service.repository.read(rid)["rounds"]["transcript"]
        assert [(l["uid"], l["text"]) for l in lines] == [(speaker[rid], texts[rid])]
    # A student of one group cannot record into another group's room.
    version = service.repository.read(rooms[1])["room"]["floor"]["version"]
    with pytest.raises(HTTPException) as error:
        service.speech(rooms[1], a[0], {"audio": AUDIO, "mimeType": "audio/wav", "phaseVersion": version})
    assert error.value.status_code == 403


# ── Points ───────────────────────────────────────────────────────────────────
def in_event(service):
    record = started_class(service, groups=2)
    rid = record["groups"][0]["roomId"]
    to_phase(service, rid, "event")
    return rid, list(service.repository.read(rid)["participants"])


def say(service, rid, uid, kind, *texts):
    service.action(rid, uid, "mic-on", {"kind": kind})
    version = service.repository.read(rid)["room"]["floor"]["version"]
    for i, text in enumerate(texts):
        service.transcriber = lambda audio, mime, t=text: t
        service.speech(rid, uid, {"audio": AUDIO, "mimeType": "audio/wav", "phaseVersion": version, "clip": i})
    service.action(rid, uid, "mic-off", {"phaseVersion": version})
    return version


def points(service, rid):
    return {uid: (p["points"], p["spoke"]) for uid, p in service.repository.read(rid)["participants"].items()}


def test_every_question_and_answer_earns_a_point(game):
    service, _ = game
    rid, uids = in_event(service)
    assert set(points(service, rid).values()) == {(0, 0)}
    say(service, rid, uids[0], "question", "첫 질문인데, 왜 그런가요?", "이어서 말함")  # One press, two clips: one time speaking.
    say(service, rid, uids[1], "answer", "답변")
    say(service, rid, uids[0], "answer", "또 말함")
    got = points(service, rid)
    assert got[uids[0]] == (2, 2) and got[uids[1]] == (1, 1) and got[uids[2]] == (0, 0)
    # Points are public table information on the participant, never in the private documents.
    assert "points" not in service.repository.read(rid)["privatePlayers"][uids[0]]


def test_pressing_without_saying_anything_earns_nothing(game):
    service, _ = game
    rid, uids = in_event(service)
    service.action(rid, uids[0], "mic-on", {"kind": "question"})
    service.transcriber = lambda audio, mime: ""
    version = service.repository.read(rid)["room"]["floor"]["version"]
    assert service.speech(rid, uids[0], {"audio": AUDIO, "mimeType": "audio/wav", "phaseVersion": version})["speech"] == "silent"
    assert points(service, rid)[uids[0]] == (0, 0)


def test_held_lines_earn_points_only_once_published_and_deleted_lines_take_them_back(game):
    service, _ = game
    rid, uids = in_event(service)
    say(service, rid, uids[0], "question", "너 바보 같은 거 알아요?")  # Caught by the expression check.
    assert points(service, rid)[uids[0]] == (0, 0)
    entry = service.repository.read(rid)["host"]["moderation"][0]
    service.action(rid, TEACHER, "review", {"entryId": entry["id"], "decision": "approve"})
    assert points(service, rid)[uids[0]] == (1, 1)
    line = service.repository.read(rid)["rounds"]["transcript"][0]
    service.action(rid, TEACHER, "line-delete", {"lineId": line["id"]})
    assert points(service, rid)[uids[0]] == (0, 0)


def test_statements_and_lines_the_teacher_writes_down_count_as_speaking(game):
    service, _ = game
    record = started_class(service, groups=2)
    rid = record["groups"][0]["roomId"]
    to_phase(service, rid, "statement")
    speaker = service.repository.read(rid)["room"]["turn"]["uid"]
    service.add_line(rid, TEACHER, {"text": "선생님이 받아 적은 입장 발표"})
    assert points(service, rid)[speaker] == (0, 1)  # Statements count as speaking, but only questions and answers earn points.


# ── Writing instead of recording ─────────────────────────────────────────────
def test_the_speaker_can_write_down_their_own_words(game):
    service, clock = game
    rid, uids = in_event(service)
    service.moderator = Moderator(mode="ai", ai_call=lambda prompt: {"verdict": "ok"})
    service.action(rid, uids[0], "mic-on", {"kind": "question"})
    body = service.add_line(rid, uids[0], {"text": "제가 쓴 질문이에요"})
    assert body["speech"] == "published"
    line = service.repository.read(rid)["rounds"]["transcript"][-1]
    assert (line["uid"], line["kind"], line["source"]) == (uids[0], "question", "typed")
    assert points(service, rid)[uids[0]] == (1, 1)
    # Right after letting go of the microphone it can still be written down, for that same turn.
    version = service.repository.read(rid)["room"]["floor"]["version"]
    service.action(rid, uids[0], "mic-off", {"phaseVersion": version})
    service.add_line(rid, uids[0], {"text": "덧붙임", "phaseVersion": version})
    assert points(service, rid)[uids[0]] == (1, 1)  # Same turn: still one time speaking.


def test_a_student_cannot_write_for_someone_else_or_an_old_turn(game):
    service, clock = game
    rid, uids = in_event(service)
    service.action(rid, uids[0], "mic-on", {"kind": "question"})
    version = service.repository.read(rid)["room"]["floor"]["version"]
    for data, status in [({"text": "남의 차례", "phaseVersion": version}, 403), ({"text": "x", "targetUid": uids[0]}, 403), ({"text": "내 차례 아님"}, 409)]:
        with pytest.raises(HTTPException) as error:
            service.add_line(rid, uids[1], data)
        assert error.value.status_code == status
    with pytest.raises(HTTPException) as error:
        service.add_line(rid, uids[0], {"text": "대신 적기", "targetUid": uids[1]})
    assert error.value.status_code == 403
    clock[0] += 10 * 60_000
    with pytest.raises(HTTPException) as error:
        service.add_line(rid, uids[0], {"text": "한참 뒤", "phaseVersion": version})
    assert error.value.status_code == 409


def test_a_students_writing_goes_through_the_ai_check(game):
    service, _ = game
    rid, uids = in_event(service)
    service.moderator = Moderator(mode="ai", ai_call=lambda prompt: {"verdict": "flag", "category": "mockery", "excerpt": None})
    service.action(rid, uids[0], "mic-on", {"kind": "question"})
    assert service.add_line(rid, uids[0], {"text": "멀쩡해 보이는 비꼬기"})["speech"] == "held"
    assert service.repository.read(rid)["rounds"]["transcript"] == []


def test_a_typed_class_never_takes_audio(game):
    service, _ = game
    record, code = open_class(service, groups=2, capture="typed")
    for i in range(6):
        classes(service).join(PUPILS[i], {"nickname": f"학생{i}", "code": code, "group": 0})
    ready(service, record)
    rid = record["groups"][0]["roomId"]
    classes(service).action(record["classId"], TEACHER, {"action": "start"})
    to_phase(service, rid, "event")
    uid = list(service.repository.read(rid)["participants"])[0]
    service.action(rid, uid, "mic-on", {"kind": "question"})  # The button still takes the floor, one at a time.
    version = service.repository.read(rid)["room"]["floor"]["version"]
    called = []
    service.transcriber = lambda audio, mime: called.append(1) or "말"
    with pytest.raises(HTTPException) as error:
        service.speech(rid, uid, {"audio": AUDIO, "mimeType": "audio/wav", "phaseVersion": version})
    assert error.value.status_code == 409 and not called
    assert service.add_line(rid, uid, {"text": "글로 남긴 질문"})["speech"] == "published"


# ── Taking back a line that was not mine ─────────────────────────────────────
def test_the_speaker_takes_back_a_line_the_next_group_put_in_their_mouth(game):
    """Seen in the crosstalk experiment: the next group's sentence written down as the speaker's."""
    service, clock = game
    rid, uids = in_event(service)
    version = say(service, rid, uids[0], "question", "옆 모둠이 한 말", "제가 묻고 싶은 건 왜 그런가요?")
    lines = service.repository.read(rid)["rounds"]["transcript"]
    assert points(service, rid)[uids[0]] == (1, 1)
    # Nobody else may take it back, not even another student of the group.
    with pytest.raises(HTTPException) as error:
        service.action(rid, uids[1], "withdraw-line", {"lineId": lines[0]["id"]})
    assert error.value.status_code == 403
    service.action(rid, uids[0], "withdraw-line", {"lineId": lines[0]["id"]})
    left = service.repository.read(rid)["rounds"]["transcript"]
    assert [l["text"] for l in left] == ["제가 묻고 싶은 건 왜 그런가요?"] and points(service, rid)[uids[0]] == (1, 1)
    # Taking back every line of that turn takes its points back too, and theirs can be written instead.
    service.action(rid, uids[0], "withdraw-line", {"lineId": left[0]["id"]})
    assert points(service, rid)[uids[0]] == (0, 0)
    service.add_line(rid, uids[0], {"text": "제가 묻고 싶은 건 왜 그런가요?", "phaseVersion": version})
    assert points(service, rid)[uids[0]] == (1, 1)


def test_an_old_line_can_only_be_taken_back_by_the_teacher(game):
    service, clock = game
    rid, uids = in_event(service)
    say(service, rid, uids[0], "question", "오래전 질문")
    line = service.repository.read(rid)["rounds"]["transcript"][0]
    clock[0] += 10 * 60_000
    with pytest.raises(HTTPException) as error:
        service.action(rid, uids[0], "withdraw-line", {"lineId": line["id"]})
    assert error.value.status_code == 409 and "선생님" in error.value.detail
    assert len(service.repository.read(rid)["rounds"]["transcript"]) == 1


# ── Fixing a name or a group before the game ────────────────────────────────
def test_student_moves_to_another_group_before_the_game(game):
    service, _ = game
    record, code = open_class(service, groups=3)
    classes(service).join("a", {"nickname": "민준", "code": code, "group": 0})
    classes(service).join("b", {"nickname": "서연", "code": code, "group": 2})
    moved = classes(service).move("a", {"nickname": "민준", "code": code, "group": 1})
    assert moved["room"]["roomId"] == record["groups"][1]["roomId"]
    first, second, _ = rooms_of(service, record)
    assert "a" not in first["participants"] and first["room"]["participantCount"] == 0
    assert "a" in second["participants"]
    assert classes(service).lookup("a", code)["joined"] == 1
    # The new group cannot take a name used in another group.
    with pytest.raises(HTTPException) as exc:
        classes(service).move("a", {"nickname": "서연", "code": code, "group": 1})
    assert exc.value.status_code == 409


def test_student_renames_in_the_same_group(game):
    service, _ = game
    record, code = open_class(service, groups=2)
    classes(service).join("a", {"nickname": "민쥰", "code": code, "group": 0})
    classes(service).join("b", {"nickname": "서연", "code": code, "group": 1})
    classes(service).move("a", {"nickname": "민준", "code": code, "group": 0})
    assert rooms_of(service, record)[0]["participants"]["a"]["nickname"] == "민준"
    with pytest.raises(HTTPException) as exc:
        classes(service).move("a", {"nickname": "서연", "code": code, "group": 0})
    assert exc.value.status_code == 409


def test_full_group_keeps_the_student_where_they_were(game):
    service, _ = game
    record, code = open_class(service, groups=2)
    room = rooms_of(service, record)[1]["room"]
    for i in range(room["maxStudents"]):
        classes(service).join(PUPILS[i], {"nickname": f"학생{i}", "code": code, "group": 1})
    classes(service).join("a", {"nickname": "민준", "code": code, "group": 0})
    with pytest.raises(HTTPException) as exc:
        classes(service).move("a", {"nickname": "민준", "code": code, "group": 1})
    assert exc.value.status_code == 409
    assert "a" in rooms_of(service, record)[0]["participants"]


def test_no_moving_once_the_game_started(game):
    service, _ = game
    record, code = open_class(service, groups=2, students=8)
    ready(service, record)
    state = rooms_of(service, record)[0]
    uid = next(iter(state["participants"]))
    service.action(state["room"]["roomId"], TEACHER, "start", {})
    assert service.repository.read(state["room"]["roomId"])["room"]["phase"] != "lobby"
    with pytest.raises(HTTPException) as exc:
        classes(service).move(uid, {"nickname": "새이름", "code": code, "group": 1})
    assert exc.value.status_code == 409


def test_single_room_rename(game):
    service, _ = game
    snap = service.create(TEACHER, {"topicId": "smartphone_class"})
    room_id, room_code = snap["room"]["roomId"], snap["room"]["code"]
    service.join("a", {"nickname": "민쥰", "code": room_code})
    service.join("b", {"nickname": "서연", "code": room_code})
    service.rename(room_id, "a", "민준")
    assert service.repository.read(room_id)["participants"]["a"]["nickname"] == "민준"
    with pytest.raises(HTTPException) as exc:
        service.rename(room_id, "a", "서연")
    assert exc.value.status_code == 409
