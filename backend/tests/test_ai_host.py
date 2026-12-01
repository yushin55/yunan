"""The AI moderator at the table: tapping it during questions and answers adds 10 seconds, once per student."""
import pytest
from fastapi import HTTPException

from conftest import TEACHER, started_room, to_phase


def ends(service, rid):
    return service.repository.read(rid)["room"]["phaseEndsAt"]


def test_each_student_adds_10_seconds_once_during_questions(game):
    service, _ = game
    rid, uids = started_room(service)
    to_phase(service, rid, "event")
    before = ends(service, rid)
    service.action(rid, uids[0], "add-time", {})
    state = service.repository.read(rid)
    assert state["room"]["phaseEndsAt"] == before + 10_000
    assert state["participants"][uids[0]]["timeAdded"] is True
    assert state["room"]["bonus"]["uid"] == uids[0] and state["room"]["bonus"]["seconds"] == 10
    with pytest.raises(HTTPException) as error:
        service.action(rid, uids[0], "add-time", {})
    assert error.value.status_code == 409 and "한 번만" in error.value.detail
    assert ends(service, rid) == before + 10_000
    service.action(rid, uids[1], "add-time", {})  # Someone else still can.
    assert ends(service, rid) == before + 20_000


def test_only_in_question_time(game):
    service, _ = game
    rid, uids = started_room(service)
    to_phase(service, rid, "statement")  # Statements in turn: not yet.
    with pytest.raises(HTTPException):
        service.action(rid, uids[0], "add-time", {})
    while service.repository.read(rid)["room"]["turn"]["stage"] != "qa":
        service.action(rid, TEACHER, "next", {})
    before = ends(service, rid)
    service.action(rid, uids[0], "add-time", {})  # Questions about the statements: yes.
    assert ends(service, rid) == before + 10_000
    service.action(rid, TEACHER, "next", {})  # The event card, still being read: not yet.
    assert service.repository.read(rid)["room"]["reading"] is True
    with pytest.raises(HTTPException):
        service.action(rid, uids[1], "add-time", {})
    to_phase(service, rid, "deduce")  # The last reasoning is not questions and answers.
    with pytest.raises(HTTPException):
        service.action(rid, uids[1], "add-time", {})
    assert service.repository.read(rid)["participants"][uids[1]]["timeAdded"] is False


def test_the_teacher_and_a_paused_game_cannot_add_time(game):
    service, _ = game
    rid, uids = started_room(service)
    to_phase(service, rid, "event")
    with pytest.raises(HTTPException) as error:
        service.action(rid, TEACHER, "add-time", {})
    assert error.value.status_code == 403
    service.action(rid, TEACHER, "pause", {})
    with pytest.raises(HTTPException):
        service.action(rid, uids[0], "add-time", {})
    assert service.repository.read(rid)["participants"][uids[0]]["timeAdded"] is False


def test_the_speaker_cut_off_by_the_end_gets_the_seconds_too(game):
    service, clock = game
    rid, uids = started_room(service)
    to_phase(service, rid, "event")
    room = service.repository.read(rid)["room"]
    clock[0] = room["phaseEndsAt"] - 5_000  # Five seconds left: the microphone ends with the phase.
    service.action(rid, uids[0], "mic-on", {"kind": "question"})
    floor = service.repository.read(rid)["room"]["floor"]
    assert floor["endsAt"] == room["phaseEndsAt"]
    service.action(rid, uids[1], "add-time", {})
    state = service.repository.read(rid)
    assert state["room"]["floor"]["endsAt"] == room["phaseEndsAt"] + 10_000
    assert state["turnLog"][str(floor["version"])]["until"] == room["phaseEndsAt"] + 10_000
