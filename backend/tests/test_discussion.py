"""Students talk into their own device, one microphone at a time; what they say is written down."""
import base64
import json

import pytest
from fastapi import HTTPException

from app.services.ai import AIUnavailable
from app.services.discussion import build_summary, transcribe
from app.services.moderation import Moderator, looks_like_question
from conftest import TEACHER, started_room, to_phase

AUDIO = base64.b64encode(b"RIFF....WAVE").decode()


def clip(service, rid, uid, text, version, number=None):
    service.transcriber = lambda audio, mime: text
    return service.speech(rid, uid, {"audio": AUDIO, "mimeType": "audio/wav", "phaseVersion": version, "clip": number})


def speak(service, rid, text):
    """Whoever's turn it is switches their microphone on, if it isn't yet, and says this."""
    room = service.repository.read(rid)["room"]
    if not room["floor"]:
        room = service.action(rid, room["turn"]["uid"], "mic-on", {"kind": "statement"})["room"]
    return clip(service, rid, room["floor"]["uid"], text, room["phaseVersion"])


def floor(service, rid):
    return service.repository.read(rid)["room"]["turn"]


def in_statement(service):
    rid, uids = started_room(service)
    to_phase(service, rid, "statement")
    return rid, uids


def in_open_floor(service, phase="event"):
    rid, uids = started_room(service)
    to_phase(service, rid, phase)
    return rid, uids


def refused(service, rid, uid, kind):
    with pytest.raises(HTTPException) as error:
        service.action(rid, uid, "mic-on", {"kind": kind})
    return error.value


def test_statements_go_in_seat_order_then_the_floor_opens(game):
    service, clock = game
    rid, uids = in_statement(service)
    spoken = []
    seconds = service.repository.read(rid)["room"]["settings"]["phaseSeconds"]["statement"]
    for _ in uids:
        room = service.repository.read(rid)["room"]
        assert room["phase"] == "statement" and room["phaseEndsAt"] == clock[0] + seconds * 1000
        spoken.append(room["turn"]["uid"])
        service.action(rid, TEACHER, "next", {})
    assert spoken == uids
    room = service.repository.read(rid)["room"]
    assert room["phase"] == "statement" and room["turn"]["stage"] == "qa" and room["turn"]["uid"] is None
    assert room["phaseEndsAt"] == clock[0] + 180_000
    service.action(rid, TEACHER, "next", {})
    room = service.repository.read(rid)["room"]
    assert room["phase"] == "event"
    assert room["turn"] is None and room["floor"] is None  # Nobody's turn now: whoever has a question goes first.


def test_only_the_student_whose_turn_it_is_can_switch_on_during_statements(game):
    service, _ = game
    rid, uids = in_statement(service)
    assert "내 차례" in refused(service, rid, uids[1], "statement").detail
    assert refused(service, rid, uids[0], "question").status_code == 409  # Questions come later.
    version = service.repository.read(rid)["room"]["phaseVersion"]
    room = service.action(rid, uids[0], "mic-on", {"kind": "statement"})["room"]
    assert room["floor"]["uid"] == uids[0] and room["phaseVersion"] == version  # Still the same turn.
    assert room["floor"]["endsAt"] == room["phaseEndsAt"]  # The turn's time is the microphone's time.
    service.action(rid, uids[0], "mic-on", {"kind": "statement"})  # A retry is harmless.
    room = service.action(rid, uids[0], "end-turn", {})["room"]
    assert room["floor"] is None and room["turn"]["uid"] == uids[1]


def test_switching_off_keeps_the_turn_so_a_reload_can_carry_on(game):
    service, _ = game
    rid, uids = in_statement(service)
    service.action(rid, uids[0], "mic-on", {"kind": "statement"})
    room = service.action(rid, uids[0], "mic-off", {})["room"]
    assert room["floor"] is None and room["turn"]["uid"] == uids[0]
    assert service.action(rid, uids[0], "mic-on", {"kind": "statement"})["room"]["floor"]["uid"] == uids[0]


def test_nobody_can_switch_on_while_someone_else_is_talking(game):
    service, _ = game
    rid, uids = in_open_floor(service)
    room = service.action(rid, uids[2], "mic-on", {"kind": "question"})["room"]
    assert room["floor"]["uid"] == uids[2]
    for other, kind in [(uids[0], "question"), (uids[1], "answer")]:
        error = refused(service, rid, other, kind)
        assert error.status_code == 409 and "학생2님이 말하고 있어요" in error.detail
    assert service.repository.read(rid)["room"]["floor"]["uid"] == uids[2]
    service.action(rid, uids[0], "mic-off", {})  # Someone else's off switch does nothing.
    assert service.repository.read(rid)["room"]["floor"]["uid"] == uids[2]
    service.action(rid, uids[2], "mic-off", {})
    assert service.action(rid, uids[1], "mic-on", {"kind": "answer"})["room"]["floor"]["uid"] == uids[1]


def test_only_the_first_press_gets_the_microphone(client, game):
    service, _ = game
    api, actor = client
    rid, uids = in_open_floor(service)
    answers = []
    for uid in uids[:3]:
        actor[0] = uid
        answers.append(api.post(f"/api/rooms/{rid}/mic-on", json={"kind": "question"}).status_code)
    assert answers == [200, 409, 409]


def test_the_time_limit_frees_the_microphone_even_if_the_speaker_vanishes(game):
    service, clock = game
    rid, uids = in_open_floor(service)
    seconds = service.repository.read(rid)["room"]["settings"]["micSeconds"]
    room = service.action(rid, uids[0], "mic-on", {"kind": "question"})["room"]
    assert room["floor"]["endsAt"] == clock[0] + seconds * 1000
    clock[0] = room["floor"]["endsAt"] - 1
    assert refused(service, rid, uids[1], "answer").status_code == 409
    clock[0] += 1  # uids[0]'s phone died; nobody has to wait for it.
    assert service.action(rid, uids[1], "mic-on", {"kind": "answer"})["room"]["floor"]["uid"] == uids[1]


def test_the_microphone_never_outlasts_the_phase(game):
    service, clock = game
    rid, uids = in_open_floor(service)
    ends = service.repository.read(rid)["room"]["phaseEndsAt"]
    clock[0] = ends - 5000
    assert service.action(rid, uids[0], "mic-on", {"kind": "question"})["room"]["floor"]["endsAt"] == ends
    clock[0] = ends
    state = service.action(rid, TEACHER, "sync", {})
    assert state["room"]["phase"] == "deduce" and state["room"]["floor"] is None


def test_each_phase_has_its_own_buttons(game):
    service, _ = game
    rid, uids = in_open_floor(service)
    assert refused(service, rid, uids[0], "rebuttal").status_code == 409
    assert refused(service, rid, uids[0], "statement").status_code == 409
    to_phase(service, rid, "vote")
    assert refused(service, rid, uids[1], "answer").status_code == 409


def test_last_reasoning_comes_between_the_event_and_the_vote(game):
    """Anyone says whom they suspect and why, until the timer ends the phase. There is no answer button."""
    service, clock = game
    rid, uids = in_open_floor(service, "deduce")
    room = service.repository.read(rid)["room"]
    assert room["phaseEndsAt"] == clock[0] + 180_000 and room["turn"] is None
    assert refused(service, rid, uids[0], "question").status_code == 409
    assert refused(service, rid, uids[0], "answer").status_code == 409
    for uid, kind, text in [(uids[2], "opinion", "3번이 사건 얘기를 잘 몰랐어요."), (uids[3], "opinion", "저는 처음부터 같은 입장이었어요.")]:
        room = service.action(rid, uid, "mic-on", {"kind": kind})["room"]
        assert room["floor"]["endsAt"] == clock[0] + 60_000  # One person holds the microphone for at most a minute.
        assert clip(service, rid, uid, text, room["phaseVersion"])["speech"] == "published"
        service.action(rid, uid, "mic-off", {})
    service.add_line(rid, TEACHER, {"text": "선생님이 받아 적은 의견", "targetUid": uids[4], "kind": "opinion"})
    lines = service.repository.read(rid)["rounds"]["transcript"]
    assert [(l["uid"], l["kind"], l["phase"]) for l in lines] == [(uids[2], "opinion", "deduce"), (uids[3], "opinion", "deduce"), (uids[4], "opinion", "deduce")]
    clock[0] = room["phaseEndsAt"]
    assert service.action(rid, TEACHER, "sync", {})["room"]["phase"] == "vote"


def test_rooms_opened_before_the_last_reasoning_still_time_it(game):
    service, clock = game
    rid, _ = started_room(service)
    service.repository.mutate(rid, lambda state: state["room"]["settings"]["phaseSeconds"].pop("deduce"))
    to_phase(service, rid, "deduce")
    assert service.repository.read(rid)["room"]["phaseEndsAt"] == clock[0] + 180_000


def test_suspicions_never_reach_the_ai_summary(game):
    service, _ = game
    rid, uids = in_statement(service)
    speak(service, rid, "안전이 먼저입니다")
    to_phase(service, rid, "deduce")
    room = service.action(rid, uids[1], "mic-on", {"kind": "opinion"})["room"]
    clip(service, rid, uids[1], "1번이 수상해요", room["phaseVersion"])
    seen = {}

    def summarizer(topic, lines):
        seen["texts"] = [l["text"] for l in lines]
        return {"positions": [{"roleId": topic["roles"][0]["id"], "points": ["안전 우선"]}], "clashes": [], "questions": [], "source": "ai"}

    service.summarizer = summarizer
    service.summarize(rid, TEACHER)
    assert seen["texts"] == ["안전이 먼저입니다"]


def test_questions_and_answers_are_recorded_under_the_name_and_kind(game):
    service, _ = game
    rid, uids = in_open_floor(service)
    for uid, kind, text in [(uids[3], "question", "급한 연락은 어떻게 하죠?"), (uids[1], "answer", "담임 선생님께 연락하면 돼요.")]:
        room = service.action(rid, uid, "mic-on", {"kind": kind})["room"]
        assert clip(service, rid, uid, text, room["phaseVersion"])["speech"] == "published"
        service.action(rid, uid, "mic-off", {})
    lines = service.repository.read(rid)["rounds"]["transcript"]
    assert [(l["uid"], l["kind"], l["phase"], l["text"]) for l in lines] == [(uids[3], "question", "event", "급한 연락은 어떻게 하죠?"), (uids[1], "answer", "event", "담임 선생님께 연락하면 돼요.")]
    assert lines[0]["turn"] != lines[1]["turn"]  # Two people, two blocks in the record.


def test_pause_switches_the_microphone_off(game):
    service, _ = game
    rid, uids = in_open_floor(service)
    service.action(rid, uids[0], "mic-on", {"kind": "question"})
    assert service.action(rid, TEACHER, "pause", {})["room"]["floor"] is None
    assert "멈췄" in refused(service, rid, uids[0], "question").detail
    service.action(rid, uids[0], "mic-off", {})  # A device catching up gets no error.
    service.action(rid, TEACHER, "resume", {})
    assert service.action(rid, uids[1], "mic-on", {"kind": "question"})["room"]["floor"]["uid"] == uids[1]


def test_extending_a_turn_extends_its_microphone(game):
    service, clock = game
    rid, uids = in_statement(service)
    service.action(rid, uids[0], "mic-on", {"kind": "statement"})
    room = service.action(rid, TEACHER, "extend", {"seconds": 60})["room"]
    assert room["floor"]["endsAt"] == room["phaseEndsAt"]
    clock[0] = room["phaseEndsAt"] - 1000
    assert clip(service, rid, uids[0], "연장한 시간에 한 말", room["phaseVersion"])["speech"] == "published"


def test_teacher_sets_how_long_one_person_can_talk(game):
    service, clock = game
    rid, uids = started_room(service)
    room = service.create(TEACHER, {"topicId": "smartphone_class", "micSeconds": 45})["room"]
    assert room["settings"]["micSeconds"] == 45
    to_phase(service, rid, "event")
    assert service.action(rid, uids[0], "mic-on", {"kind": "question"})["room"]["floor"]["endsAt"] == clock[0] + service.repository.read(rid)["room"]["settings"]["micSeconds"] * 1000


def test_mic_time_limit_is_checked(client, game):
    service, _ = game
    api, actor = client
    rid, uids = in_open_floor(service)
    room = service.create(TEACHER, {"topicId": "smartphone_class"})["room"]["roomId"]
    for seconds, status in [(5, 422), (121, 422), (10, 200), (120, 200)]:
        assert api.post(f"/api/rooms/{room}/settings", json={"micSeconds": seconds}).status_code == status, seconds
    assert api.post(f"/api/rooms/{rid}/mic-on", json={"kind": "shout"}).status_code == 422
    assert api.post(f"/api/rooms/{rid}/mic-on", json={"kind": "question"}).status_code == 403  # Teachers have no microphone.
    actor[0] = "stranger"
    assert api.post(f"/api/rooms/{rid}/mic-on", json={"kind": "question"}).status_code == 403


def test_time_running_out_passes_the_floor_automatically(game):
    service, clock = game
    rid, uids = in_statement(service)
    version = service.repository.read(rid)["room"]["phaseVersion"]
    clock[0] = service.repository.read(rid)["room"]["phaseEndsAt"] + 1
    state = service.action(rid, uids[3], "sync", {"phaseVersion": version})
    assert state["room"]["turn"]["uid"] == uids[1]
    assert state["room"]["phaseVersion"] == version + 1
    # A second client with the same deadline does not skip another speaker.
    assert service.action(rid, uids[4], "sync", {"phaseVersion": version})["room"]["turn"]["uid"] == uids[1]


def test_only_the_speaker_can_finish_their_own_turn(game):
    service, _ = game
    rid, uids = in_statement(service)
    version = service.repository.read(rid)["room"]["phaseVersion"]
    service.action(rid, uids[2], "end-turn", {"phaseVersion": version})
    assert floor(service, rid)["uid"] == uids[0]
    service.action(rid, uids[0], "end-turn", {"phaseVersion": version})
    assert floor(service, rid)["uid"] == uids[1]
    service.action(rid, uids[0], "end-turn", {"phaseVersion": version})  # Double tap.
    assert floor(service, rid)["uid"] == uids[1]


def test_pause_freezes_the_turn_and_extend_adds_to_it(game):
    service, clock = game
    rid, uids = in_statement(service)
    remaining = service.repository.read(rid)["room"]["phaseEndsAt"] - clock[0]
    service.action(rid, TEACHER, "pause", {})
    clock[0] += 10 * 60 * 1000
    room = service.action(rid, TEACHER, "sync", {"phaseVersion": service.repository.read(rid)["room"]["phaseVersion"]})["room"]
    assert room["paused"] and room["turn"]["uid"] == uids[0]
    with pytest.raises(HTTPException) as error:
        service.action(rid, uids[0], "end-turn", {})
    assert "멈췄" in error.value.detail
    room = service.action(rid, TEACHER, "resume", {})["room"]
    assert room["phaseEndsAt"] - clock[0] == remaining
    room = service.action(rid, TEACHER, "extend", {"seconds": 60})["room"]
    assert room["phaseEndsAt"] - clock[0] == remaining + 60_000


def test_teacher_can_call_someone_up_next_without_cutting_the_speaker_off(game):
    service, _ = game
    rid, uids = in_statement(service)
    version = service.repository.read(rid)["room"]["phaseVersion"]
    service.action(rid, TEACHER, "speaker", {"targetUid": uids[3], "phaseVersion": version})
    turn = floor(service, rid)
    assert turn["uid"] == uids[0]  # The current speaker carries on.
    assert service.repository.read(rid)["room"]["phaseVersion"] == version
    assert turn["order"] == [uids[0], uids[3], uids[1], uids[2], uids[4], uids[5]]  # Same people, nobody twice.
    service.action(rid, TEACHER, "speaker", {"targetUid": uids[5], "phaseVersion": version})  # Changing the mind.
    assert floor(service, rid)["order"] == [uids[0], uids[5], uids[3], uids[1], uids[2], uids[4]]
    service.action(rid, TEACHER, "next", {})
    assert floor(service, rid)["uid"] == uids[5]
    with pytest.raises(HTTPException):  # Already spoke: not called again.
        service.action(rid, TEACHER, "speaker", {"targetUid": uids[0]})
    service.action(rid, TEACHER, "next", {})
    assert floor(service, rid)["uid"] == uids[3]
    with pytest.raises(HTTPException):
        service.action(rid, TEACHER, "speaker", {"targetUid": "stranger"})
    to_phase(service, rid, "event")
    with pytest.raises(HTTPException):  # The floor is open: nobody needs calling on.
        service.action(rid, TEACHER, "speaker", {"targetUid": uids[1]})


def test_skipping_a_phase_jumps_past_the_remaining_turns(game):
    service, _ = game
    rid, uids = in_statement(service)
    room = service.action(rid, TEACHER, "skip-phase", {"phaseVersion": service.repository.read(rid)["room"]["phaseVersion"]})["room"]
    assert room["phase"] == "event"
    service.action(rid, TEACHER, "skip-phase", {"phaseVersion": 0})  # Stale click does nothing.
    assert service.repository.read(rid)["room"]["phase"] == "event"


def test_speech_goes_to_whoever_held_the_floor_when_it_was_recorded(game):
    service, _ = game
    rid, uids = in_statement(service)
    recorded_during = service.action(rid, uids[0], "mic-on", {"kind": "statement"})["room"]["phaseVersion"]
    service.action(rid, TEACHER, "next", {})  # The floor moved while the audio was uploading.
    result = clip(service, rid, uids[0], "제 역할에게는 안전이 가장 중요합니다.", recorded_during)
    assert result["speech"] == "published"
    line = service.repository.read(rid)["rounds"]["transcript"][0]
    assert line["uid"] == uids[0] and line["phase"] == "statement" and line["kind"] == "statement" and line["source"] == "voice" and line["turn"] == recorded_during
    speak(service, rid, "저는 조금 다르게 생각해요.")
    assert service.repository.read(rid)["rounds"]["transcript"][1]["uid"] == uids[1]


def test_clips_arriving_out_of_order_keep_the_order_they_were_said(game):
    service, _ = game
    rid, uids = in_statement(service)
    version = service.action(rid, uids[0], "mic-on", {"kind": "statement"})["room"]["phaseVersion"]
    for number, text in [(2, "두 번째"), (3, "세 번째"), (1, "첫 번째")]:
        clip(service, rid, uids[0], text, version, number)
    service.add_line(rid, TEACHER, {"text": "직접 넣은 말"})
    service.action(rid, TEACHER, "next", {})
    following = service.action(rid, uids[1], "mic-on", {"kind": "statement"})["room"]["phaseVersion"]
    clip(service, rid, uids[1], "다음 차례", following, 5)
    clip(service, rid, uids[0], "앞 차례의 늦은 말", version, 4)
    assert [l["text"] for l in service.repository.read(rid)["rounds"]["transcript"]] == ["첫 번째", "두 번째", "세 번째", "앞 차례의 늦은 말", "직접 넣은 말", "다음 차례"]


def test_audio_is_never_stored_and_silence_adds_nothing(game):
    service, _ = game
    rid, _ = in_statement(service)
    assert speak(service, rid, "")["speech"] == "silent"
    state = service.repository.read(rid)
    assert state["rounds"]["transcript"] == []
    speak(service, rid, "기록될 말")
    assert AUDIO not in json.dumps(service.repository.read(rid), ensure_ascii=False)


def test_only_the_student_holding_the_microphone_can_send_audio(client, game):
    service, clock = game
    api, actor = client
    rid, uids = started_room(service)
    service.transcriber = lambda audio, mime: "말"
    body = {"audio": AUDIO, "mimeType": "audio/wav", "phaseVersion": service.repository.read(rid)["room"]["phaseVersion"]}
    actor[0] = uids[0]
    assert api.post(f"/api/rooms/{rid}/speech", json=body).status_code == 409  # Nobody has the floor yet.
    to_phase(service, rid, "statement")
    body["phaseVersion"] = service.repository.read(rid)["room"]["phaseVersion"]
    assert api.post(f"/api/rooms/{rid}/speech", json=body).status_code == 409  # My turn, but the microphone is off.
    service.action(rid, uids[0], "mic-on", {"kind": "statement"})
    assert api.post(f"/api/rooms/{rid}/speech", json={**body, "mimeType": "video/mp4"}).status_code == 422
    assert api.post(f"/api/rooms/{rid}/speech", json={**body, "audio": "not base64!"}).status_code == 422
    assert api.post(f"/api/rooms/{rid}/speech", json={**body, "audio": "A" * 2_000_004}).status_code == 422
    assert api.post(f"/api/rooms/{rid}/speech", json=body).status_code == 200
    # Long after the turn ended the record is closed, so an old turn can't be used to keep talking.
    clock[0] = service.repository.read(rid)["room"]["floor"]["endsAt"] + 91_000
    assert api.post(f"/api/rooms/{rid}/speech", json=body).status_code == 409
    for who in (uids[1], TEACHER, "stranger"):
        actor[0] = who
        assert api.post(f"/api/rooms/{rid}/speech", json=body).status_code == 403, who
    actor[0] = uids[0]
    # A student may write down only their own recent turn (see test_classes.py); this one is long over.
    assert api.post(f"/api/rooms/{rid}/line-add", json={"text": "내가 쓴 발언"}).status_code == 409
    assert api.post(f"/api/rooms/{rid}/line-add", json={"text": "남의 발언", "targetUid": uids[1]}).status_code == 403
    for path, payload in [("line-edit", {"lineId": "m1", "text": "고침"}), ("line-delete", {"lineId": "m1"}), ("speaker", {"targetUid": uids[1]}), ("skip-phase", {}), ("summary", {})]:
        assert api.post(f"/api/rooms/{rid}/{path}", json=payload).status_code == 403, path


def test_transcription_outage_is_reported_and_stores_nothing(game):
    service, _ = game
    rid, uids = in_statement(service)
    version = service.action(rid, uids[0], "mic-on", {"kind": "statement"})["room"]["phaseVersion"]
    service.transcriber = lambda audio, mime: (_ for _ in ()).throw(AIUnavailable("down"))
    with pytest.raises(HTTPException) as error:
        service.speech(rid, uids[0], {"audio": AUDIO, "mimeType": "audio/wav", "phaseVersion": version})
    assert error.value.status_code == 503
    assert error.value.detail["retryable"] is True
    assert service.repository.read(rid)["rounds"]["transcript"] == []


@pytest.mark.parametrize("code", ["ai_auth", "ai_configuration", "ai_billing", "ai_service_blocked"])
def test_transcription_setup_failures_are_actionable_without_exposing_credentials(game, client, code):
    service, _ = game
    rid, uids = in_statement(service)
    version = service.action(rid, uids[0], "mic-on", {"kind": "statement"})["room"]["phaseVersion"]
    service.transcriber = lambda audio, mime: (_ for _ in ()).throw(AIUnavailable("private-provider-error", code=code, retryable=False))
    api, actor = client
    actor[0] = uids[0]
    response = api.post(f"/api/rooms/{rid}/speech", json={"audio": AUDIO, "mimeType": "audio/wav", "phaseVersion": version})
    assert response.status_code == 503
    detail = response.json()["detail"]
    assert detail["code"] == code
    assert detail["retryable"] is False
    assert "private-provider-error" not in response.text
    assert "관리자" in detail["message"]
    assert service.repository.read(rid)["rounds"]["transcript"] == []


def test_rude_speech_waits_for_the_teacher_and_never_reaches_the_shared_record(game):
    service, _ = game
    rid, uids = in_statement(service)
    assert speak(service, rid, "너 진짜 멍청하다")["speech"] == "held"
    state = service.repository.read(rid)
    assert state["rounds"]["transcript"] == []
    entry = state["host"]["moderation"][-1]
    assert entry["status"] == "flagged" and entry["uid"] == uids[0] and entry["category"] == "personal_attack"
    assert "멍청" not in json.dumps({k: v for k, v in service.read(rid, uids[1]).items()}, ensure_ascii=False)
    service.action(rid, TEACHER, "review", {"entryId": entry["id"], "decision": "return"})
    assert service.repository.read(rid)["rounds"]["transcript"] == []
    assert uids[0] in service.repository.read(rid)["participants"]  # Nobody is removed automatically.
    with pytest.raises(HTTPException):
        service.action(rid, TEACHER, "review", {"entryId": entry["id"], "decision": "approve"})


def test_moderation_outage_holds_the_line_and_approval_keeps_its_place(game):
    service, _ = game
    rid, uids = in_statement(service)
    service.moderator = Moderator(mode="ai", ai_call=lambda prompt: (_ for _ in ()).throw(AIUnavailable("down")))
    assert speak(service, rid, "먼저 한 말")["speech"] == "held"
    service.moderator = Moderator(mode="rules")
    speak(service, rid, "나중에 한 말")
    entry = service.read(rid, TEACHER)["host"]["moderation"][0]
    assert entry["status"] == "pending_review"
    service.action(rid, TEACHER, "review", {"entryId": entry["id"], "decision": "approve"})
    lines = service.repository.read(rid)["rounds"]["transcript"]
    assert [l["text"] for l in lines] == ["먼저 한 말", "나중에 한 말"]
    assert lines[0]["viaTeacher"] is True


def test_teacher_corrects_recognition_mistakes_and_types_what_was_missed(game):
    service, _ = game
    rid, uids = in_statement(service)
    speak(service, rid, "학교 시시티비는 늘려야 합니다")
    line = service.repository.read(rid)["rounds"]["transcript"][0]
    service.action(rid, TEACHER, "line-edit", {"lineId": line["id"], "text": "학교 CCTV는 늘려야 합니다"})
    assert service.repository.read(rid)["rounds"]["transcript"][0]["text"] == "학교 CCTV는 늘려야 합니다"
    service.add_line(rid, TEACHER, {"text": "마이크가 놓친 말"})
    lines = service.repository.read(rid)["rounds"]["transcript"]
    assert lines[1]["source"] == "typed" and lines[1]["uid"] == uids[0]
    service.action(rid, TEACHER, "line-delete", {"lineId": line["id"]})
    assert [l["text"] for l in service.repository.read(rid)["rounds"]["transcript"]] == ["마이크가 놓친 말"]
    with pytest.raises(HTTPException):
        service.action(rid, TEACHER, "line-edit", {"lineId": line["id"], "text": "지운 줄"})
    to_phase(service, rid, "vote")
    with pytest.raises(HTTPException):
        service.add_line(rid, TEACHER, {"text": "말하는 단계가 아님"})


def test_summary_sees_only_roles_and_published_words(game):
    service, _ = game
    rid, uids = in_statement(service)
    speak(service, rid, "안전이 먼저입니다")
    speak(service, rid, "너 진짜 멍청하다")  # Held back.
    seen = {}

    def summarizer(topic, lines):
        seen["lines"] = lines
        return {"positions": [{"roleId": topic["roles"][0]["id"], "points": ["안전 우선"]}], "clashes": [], "questions": [], "source": "ai"}

    service.summarizer = summarizer
    result = service.summarize(rid, TEACHER)
    assert result["rounds"]["summary"]["positions"][0]["points"] == ["안전 우선"]
    assert [l["text"] for l in seen["lines"]] == ["안전이 먼저입니다"]
    assert all(set(l) == {"roleId", "speaker", "phase", "kind", "text"} for l in seen["lines"])  # No uid, nickname or secret.
    # Roles only become public after the role phase, and switcher status is never passed.
    state = service.repository.read(rid)
    assert seen["lines"][0]["roleId"] == state["participants"][uids[0]]["roleId"]


def test_each_statement_gets_its_own_card_for_the_person_who_said_it(game):
    service, _ = game
    rid, uids = in_statement(service)
    speak(service, rid, "안전이 먼저입니다")
    service.action(rid, TEACHER, "next", {})
    speak(service, rid, "사생활도 중요합니다")
    seen = {}

    def summarizer(topic, lines):
        seen["speakers"] = [l["speaker"] for l in lines]
        return {"positions": [{"roleId": topic["roles"][0]["id"], "points": ["요점"]}], "clashes": [], "questions": [],
                "statements": [{"speaker": 2, "text": "사생활 보호"}, {"speaker": 1, "text": "안전 우선"}, {"speaker": 99, "text": "없는 사람"}], "source": "ai"}

    service.summarizer = summarizer
    summary = service.summarize(rid, TEACHER)["rounds"]["summary"]
    assert seen["speakers"] == [1, 2]  # Seat numbers, not names.
    assert summary["statements"] == [{"uid": uids[1], "text": "사생활 보호"}, {"uid": uids[0], "text": "안전 우선"}]


def test_summary_runs_only_when_the_record_changed(game):
    service, _ = game
    rid, _ = in_statement(service)
    calls = []

    def summarizer(topic, lines):
        calls.append(len(lines))
        return {"positions": [{"roleId": topic["roles"][0]["id"], "points": ["요점"]}], "clashes": [], "questions": [], "source": "ai"}

    service.summarizer = summarizer
    service.summarize(rid, TEACHER)
    assert calls == []  # Nothing said yet.
    speak(service, rid, "첫 발언")
    service.summarize(rid, TEACHER)
    service.summarize(rid, TEACHER)
    assert calls == [1]
    line = service.repository.read(rid)["rounds"]["transcript"][0]
    service.action(rid, TEACHER, "line-edit", {"lineId": line["id"], "text": "고친 발언"})
    service.summarize(rid, TEACHER)
    assert calls == [1, 1]


def test_summary_outage_keeps_the_record(game):
    service, _ = game
    rid, _ = in_statement(service)
    speak(service, rid, "기록은 남아요")
    service.summarizer = lambda topic, lines: (_ for _ in ()).throw(AIUnavailable("down"))
    with pytest.raises(HTTPException) as error:
        service.summarize(rid, TEACHER)
    assert error.value.status_code == 503
    assert len(service.repository.read(rid)["rounds"]["transcript"]) == 1


TOPIC = {"title": "주제", "roles": [{"id": "a", "name": "학생회 대표"}, {"id": "b", "name": "학부모"}]}


def test_summary_prompt_has_no_people_and_bad_ai_output_is_filtered():
    prompts = []

    def ai(prompt, timeout, max_tokens):
        prompts.append(prompt)
        return {
            "positions": [{"role": "학생회 대표", "points": ["규칙은 함께 정해요", "닥쳐"]}, {"role": "만들어 낸 역할", "points": ["무시"]}, "이상한 값"],
            "clashes": ["자율과 안전", 3],
            "questions": "질문 아님",
        }

    summary = build_summary(TOPIC, [{"roleId": "a", "speaker": 3, "phase": "statement", "kind": "statement", "text": "함께 정해요"}, {"roleId": "b", "speaker": 4, "phase": "event", "kind": "question", "text": "누가 정하나요?"}], ai_call=ai)
    assert summary["positions"] == [{"roleId": "a", "points": ["규칙은 함께 정해요"]}]
    assert summary["clashes"] == ["자율과 안전"] and summary["questions"] == []
    assert "[입장 발표 3번] 학생회 대표: 함께 정해요" in prompts[0] and "[질문] 학부모: 누가 정하나요?" in prompts[0] and "수상한지" in prompts[0]


def test_statement_cards_only_keep_clean_lines_for_people_who_spoke():
    def ai(prompt, timeout, max_tokens):
        return {
            "positions": [{"role": "학생회 대표", "points": ["요점"]}],
            "statements": [{"speaker": 3, "text": "규칙은 함께 정해요"}, {"speaker": 4, "text": "말하지 않은 사람"}, {"speaker": 3, "text": "닥쳐"}, {"speaker": "3", "text": "번호가 글자"}, "이상한 값"],
        }

    summary = build_summary(TOPIC, [{"roleId": "a", "speaker": 3, "phase": "statement", "kind": "statement", "text": "함께 정해요"}], ai_call=ai)
    assert summary["statements"] == [{"speaker": 3, "text": "규칙은 함께 정해요"}]
    no_cards = build_summary(TOPIC, [{"roleId": "a", "speaker": 3, "phase": "statement", "kind": "statement", "text": "함께 정해요"}], ai_call=lambda prompt, timeout, max_tokens: {"positions": [{"role": "학생회 대표", "points": ["요점"]}]})
    assert no_cards["statements"] == []


def test_empty_summary_counts_as_a_failure():
    with pytest.raises(AIUnavailable):
        build_summary(TOPIC, [{"roleId": "a", "speaker": 1, "phase": "event", "kind": "answer", "text": "말"}], ai_call=lambda prompt, timeout, max_tokens: {"positions": []})


def test_transcribe_returns_clean_text_or_nothing():
    assert transcribe(AUDIO, "audio/wav", ai_call=lambda p, a, m: {"text": " 안녕하세요\x01 "}) == "안녕하세요"
    assert transcribe(AUDIO, "audio/wav", ai_call=lambda p, a, m: {"text": None}) == ""
    assert transcribe(AUDIO, "audio/wav", ai_call=lambda p, a, m: {}) == ""


def test_after_the_statements_anyone_can_ask_about_them(game):
    service, clock = game
    rid, uids = in_statement(service)
    for _ in uids:
        service.action(rid, TEACHER, "next", {})
    assert "차례" in str(pytest.raises(HTTPException, service.action, rid, TEACHER, "speaker", {"targetUid": uids[0]}).value.detail)
    assert refused(service, rid, uids[0], "statement").status_code == 409
    room = service.action(rid, uids[3], "mic-on", {"kind": "question"})["room"]
    assert room["phase"] == "statement" and room["floor"]["uid"] == uids[3]
    assert room["floor"]["endsAt"] == clock[0] + room["settings"]["micSeconds"] * 1000
    assert clip(service, rid, uids[3], "왜 그렇게 생각해요?", room["phaseVersion"])["speech"] == "published"
    service.action(rid, uids[3], "mic-off", {})
    assert service.action(rid, uids[0], "mic-on", {"kind": "answer"})["room"]["floor"]["uid"] == uids[0]
    line = service.repository.read(rid)["rounds"]["transcript"][-1]
    assert (line["uid"], line["phase"], line["kind"]) == (uids[3], "statement", "question")
    clock[0] = service.repository.read(rid)["room"]["phaseEndsAt"]
    assert service.action(rid, TEACHER, "sync", {})["room"]["phase"] == "event"


def card_summary(topic, lines):
    """Stand-in AI: one line per speaker, from their first words."""
    statements = [{"speaker": l["speaker"], "text": f"요약: {l['text'][:6]}"} for l in lines if l["kind"] == "statement"]
    return {"positions": [{"roleId": topic["roles"][0]["id"], "points": ["요점"]}], "clashes": [], "questions": [], "statements": statements, "source": "ai"}


def test_the_server_sums_up_a_statement_as_soon_as_the_turn_ends(game):
    service, _ = game
    rid, uids = in_statement(service)
    service.summarizer = card_summary
    speak(service, rid, "안전이 먼저입니다")
    assert "summary" not in service.repository.read(rid)["rounds"]  # Not while still talking.
    room = service.action(rid, uids[0], "end-turn", {})  # No teacher screen involved.
    assert room["rounds"]["summary"]["statements"] == [{"uid": uids[0], "text": "요약: 안전이 먼저"}]
    speak(service, rid, "사생활도 중요합니다")
    clock_state = service.repository.read(rid)["room"]
    service.action(rid, TEACHER, "sync", {"phaseVersion": clock_state["phaseVersion"]})  # Not over yet: nothing.
    assert len(service.repository.read(rid)["rounds"]["summary"]["statements"]) == 1


def test_a_turn_that_runs_out_of_time_is_summed_up_too(game):
    service, clock = game
    rid, uids = in_statement(service)
    service.summarizer = card_summary
    speak(service, rid, "시간이 다 됐어요")
    room = service.repository.read(rid)["room"]
    clock[0] = room["phaseEndsAt"] + 1
    state = service.action(rid, uids[3], "sync", {"phaseVersion": room["phaseVersion"]})
    assert state["room"]["turn"]["uid"] == uids[1]
    assert state["rounds"]["summary"]["statements"][0]["uid"] == uids[0]


def test_words_that_arrive_after_the_turn_still_reach_the_card(game):
    service, _ = game
    rid, uids = in_statement(service)
    service.summarizer = card_summary
    version = service.action(rid, uids[0], "mic-on", {"kind": "statement"})["room"]["phaseVersion"]
    service.action(rid, uids[0], "end-turn", {})  # Nothing written down yet: no summary.
    assert "summary" not in service.repository.read(rid)["rounds"]
    clip(service, rid, uids[0], "늦게 도착한 말", version)
    assert service.repository.read(rid)["rounds"]["summary"]["statements"] == [{"uid": uids[0], "text": "요약: 늦게 도착한"}]


def test_the_game_goes_on_when_the_ai_is_down(game):
    service, _ = game
    rid, uids = in_statement(service)  # The test service has no AI.
    speak(service, rid, "안전이 먼저입니다")
    room = service.action(rid, uids[0], "end-turn", {})["room"]
    assert room["turn"]["uid"] == uids[1]
    assert "summary" not in service.repository.read(rid)["rounds"]



def test_teacher_writes_down_any_students_words_without_waiting_for_the_ai(game):
    service, clock = game
    rid, uids = in_statement(service)
    service.moderator.review = lambda text: (_ for _ in ()).throw(AssertionError("the AI check is for students"))
    # A statement for the student speaking now, and later for an earlier speaker: it joins their own turn.
    first_turn = service.repository.read(rid)["room"]["phaseVersion"]
    assert service.add_line(rid, TEACHER, {"text": "첫 번째 발표", "targetUid": uids[0], "kind": "statement"})["speech"] == "published"
    service.action(rid, TEACHER, "next", {})
    service.add_line(rid, TEACHER, {"text": "늦게 적은 첫 발표", "targetUid": uids[0], "kind": "statement"})
    lines = service.repository.read(rid)["rounds"]["transcript"]
    assert [(l["uid"], l["turn"], l["kind"]) for l in lines] == [(uids[0], first_turn, "statement")] * 2
    with pytest.raises(HTTPException) as early:
        service.add_line(rid, TEACHER, {"text": "아직 차례 전", "targetUid": uids[3], "kind": "statement"})
    assert early.value.status_code == 409
    with pytest.raises(HTTPException) as no_qa:
        service.add_line(rid, TEACHER, {"text": "질문", "targetUid": uids[2], "kind": "question"})
    assert no_qa.value.status_code == 409  # Questions come after the statements.
    to_phase(service, rid, "event")
    # In the open floor a question and its answer each get their own turn, in order, while a student holds the microphone.
    held = service.action(rid, uids[4], "mic-on", {"kind": "question"})["room"]["floor"]
    service.add_line(rid, TEACHER, {"text": "누가 관리하나요?", "targetUid": uids[2], "kind": "question"})
    service.add_line(rid, TEACHER, {"text": "행정실이 관리해요.", "targetUid": uids[1], "kind": "answer"})
    room = service.repository.read(rid)["room"]
    assert room["floor"] == held
    asked, answered = service.repository.read(rid)["rounds"]["transcript"][-2:]
    assert (asked["uid"], asked["kind"], answered["uid"], answered["kind"]) == (uids[2], "question", uids[1], "answer")
    assert asked["turn"] < answered["turn"]
    # Rude words still go to the review list, even typed by the teacher.
    assert service.add_line(rid, TEACHER, {"text": "닥쳐", "targetUid": uids[2], "kind": "question"})["speech"] == "held"


# ── Is it a question? ────────────────────────────────────────────────────────
@pytest.mark.parametrize("text", ["왜 그렇게 생각하세요?", "그럼 급한 연락은 어떻게 하나요", "이유를 설명해 주세요", "그게 최선입니까", "다른 방법은 없을까요", "정말 필요한가요", "그 점이 궁금해요", "누가 책임질까"])
def test_questions_by_their_shape(text):
    assert looks_like_question(text)


@pytest.mark.parametrize("text", ["저는 반대합니다.", "안전이 중요하니까 막아야 해요.", "저는 그냥 그렇게 생각합니다", "학교에 가야 해요", "수업에 방해가 되기 때문이에요."])
def test_statements_are_not_questions(text):
    assert not looks_like_question(text)


def ask(service, rid, uid, text, kind="question"):
    room = service.action(rid, uid, "mic-on", {"kind": kind})["room"]
    clip(service, rid, uid, text, room["phaseVersion"])
    service.action(rid, uid, "mic-off", {})
    return service.repository.read(rid)["rounds"]["transcript"][-1]


def test_the_question_button_earns_a_point_only_for_a_question(game):
    service, _ = game
    rid, uids = in_open_floor(service)
    points = lambda uid: service.repository.read(rid)["participants"][uid]["points"]  # noqa: E731
    assert ask(service, rid, uids[0], "왜 그렇게 생각하세요?")["asked"] is True and points(uids[0]) == 1
    line = ask(service, rid, uids[1], "저는 그냥 반대합니다.")
    assert line["asked"] is False and points(uids[1]) == 0
    assert service.repository.read(rid)["participants"][uids[1]]["spoke"] == 1  # Still on the record.
    service.action(rid, TEACHER, "line-edit", {"lineId": line["id"], "text": "왜 반대하시나요?"})
    assert points(uids[1]) == 1
    assert "asked" not in ask(service, rid, uids[2], "필요하기 때문입니다.", "answer") and points(uids[2]) == 1
    service.add_line(rid, TEACHER, {"text": "선생님이 질문으로 적음", "targetUid": uids[3], "kind": "question"})
    assert points(uids[3]) == 1  # The teacher's word is enough.


def test_one_question_in_a_turn_is_enough_and_the_ai_decides_when_there_is_one(game):
    service, _ = game
    rid, uids = in_open_floor(service)
    room = service.action(rid, uids[0], "mic-on", {"kind": "question"})["room"]
    clip(service, rid, uids[0], "저는 이렇게 생각해요.", room["phaseVersion"])
    clip(service, rid, uids[0], "왜 다르게 보시나요?", room["phaseVersion"])
    service.action(rid, uids[0], "mic-off", {})
    assert service.repository.read(rid)["participants"][uids[0]]["points"] == 1
    service.moderator = Moderator(mode="ai", ai_call=lambda prompt: {"verdict": "ok", "question": "예산" in prompt.split("받아쓴 글: ")[1].split("상황:")[0]})
    assert ask(service, rid, uids[1], "예산은 누가 부담하는지")["asked"] is True
    assert ask(service, rid, uids[2], "정말 좋은 의견 아닌가요?")["asked"] is False


def judge(service, **answer):
    prompts = []
    service.moderator = Moderator(mode="ai", ai_call=lambda prompt: prompts.append(prompt) or {"verdict": "ok", **answer})
    return prompts


def test_an_off_topic_question_stays_on_the_record_without_a_point(game):
    service, _ = game
    rid, uids = in_open_floor(service)
    points = lambda uid: service.repository.read(rid)["participants"][uid]["points"]  # noqa: E731
    judge(service, question=True, relevant=False, gist="점심 메뉴는 무엇인가요?")
    line = ask(service, rid, uids[0], "오늘 점심 뭐 먹었어요?")
    assert line["asked"] is False and line["askedWhy"] == "off_topic" and points(uids[0]) == 0
    judge(service, question=True, relevant=True, gist="급한 연락은 어떻게 받나요?")
    line = ask(service, rid, uids[1], "그러니까 그 급한 연락 같은 거는 어떻게 받는지 궁금해요")
    assert line["asked"] is True and line["gist"] == "급한 연락은 어떻게 받나요?" and points(uids[1]) == 1
    # One call, and an answer is checked as before, without the extra questions.
    prompts = judge(service, question=False, relevant=False, gist="x")
    answer = ask(service, rid, uids[2], "담임 선생님께 연락합니다.", "answer")
    assert len(prompts) == 1 and "gist" not in prompts[0] and "asked" not in answer and "gist" not in answer and points(uids[2]) == 1


def test_the_check_knows_the_game_but_never_who_anyone_is(game):
    service, _ = game
    rid, uids = in_open_floor(service)
    ask(service, rid, uids[0], "학습용 사용은 누가 구분하나요?")
    prompts = judge(service, question=True, relevant=True, gist="왜 그런가요?")
    room = service.action(rid, uids[1], "mic-on", {"kind": "question"})["room"]
    clip(service, rid, uids[1], "아까 말씀하신 건데요", room["phaseVersion"], 0)
    clip(service, rid, uids[1], "왜 그런가요?", room["phaseVersion"], 1)
    state = service.repository.read(rid)
    assert len(prompts) == 2  # Still one call per stretch of speech.
    for text in (state["room"]["topic"]["title"], state["host"]["event"]["title"], "학습용 사용은 누가 구분하나요?"):
        assert text in prompts[1]
    assert "아까 말씀하신 건데요" in prompts[1]  # The same turn so far: a question split by a pause is judged whole.
    for hidden in [p["nickname"] for p in state["participants"].values()] + uids + ["isSwitcher"]:
        assert repr(hidden) not in prompts[1]


def test_without_a_usable_answer_the_shape_decides_and_a_bad_summary_is_dropped(game):
    service, _ = game
    rid, uids = in_open_floor(service)
    judge(service, question="yes", relevant=None, gist=["x"])
    line = ask(service, rid, uids[0], "왜 그런가요?")
    assert line["asked"] is True and "gist" not in line
    judge(service, question=True, relevant=True, gist="너 바보야?")
    assert "gist" not in ask(service, rid, uids[1], "왜 그런가요?")


def test_the_teacher_overrules_the_check(client, game):
    service, _ = game
    api, actor = client
    rid, uids = in_open_floor(service)
    points = lambda: service.repository.read(rid)["participants"][uids[0]]["points"]  # noqa: E731
    judge(service, question=True, relevant=False, gist="")
    room = service.action(rid, uids[0], "mic-on", {"kind": "question"})["room"]
    clip(service, rid, uids[0], "그건 왜 그래요?", room["phaseVersion"], 0)
    line = service.repository.read(rid)["rounds"]["transcript"][-1]
    actor[0] = uids[0]
    assert api.post(f"/api/rooms/{rid}/line-asked", json={"lineId": line["id"], "asked": True}).status_code == 403
    actor[0] = TEACHER
    assert api.post(f"/api/rooms/{rid}/line-asked", json={"lineId": line["id"], "asked": True}).status_code == 200
    assert points() == 1
    clip(service, rid, uids[0], "이어서 말함", room["phaseVersion"], 1)  # Arrives after the teacher decided.
    assert all(l["asked"] for l in service.repository.read(rid)["rounds"]["transcript"]) and points() == 1
    service.action(rid, TEACHER, "line-asked", {"lineId": line["id"], "asked": False})
    assert points() == 0
