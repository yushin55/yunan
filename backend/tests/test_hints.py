"""Suggested questions in the event phase: a question that just asks one of them earns no points."""
import json

import pytest
from fastapi import HTTPException

from app.repositories.rooms import projections
from app.services.ai import AIUnavailable
from app.services.hints import build_hints, example_hints, similar_to_hint
from app.services.moderation import Verdict
from conftest import TEACHER, started_room, to_phase
from test_discussion import ask


def in_event(service, **kwargs):
    rid, uids = started_room(service, **kwargs)
    to_phase(service, rid, "event")
    service.action(rid, TEACHER, "open-questions", {})
    return rid, uids


def test_hints_are_saved_for_the_student_and_counted_for_the_teacher(game):
    service, _ = game
    seen = []
    service.hinter = lambda topic, role, event, lines: seen.append((role, event)) or ["학부모님은 이 일을 어떻게 보세요?", "선생님은 무엇이 걱정되세요?", "학생 입장은 어떤가요?"]
    rid, uids = in_event(service)
    me = service.hint(rid, uids[0])["me"]
    assert me["hints"]["questions"][0] == "학부모님은 이 일을 어떻게 보세요?" and me["hints"]["source"] == "ai"
    assert me["hintAt"]
    assert uids[0] in service.read(rid, TEACHER)["host"]["hints"]
    assert seen[0][0]["id"] == service.repository.read(rid)["privatePlayers"][uids[0]]["roleId"]
    # A second press shows the same ones: no new AI call.
    service.hint(rid, uids[0])
    assert len(seen) == 1


HINTS = ["학부모 입장에서는 이번 일을 어떻게 보세요?", "교사 입장에서는 어떤 점이 가장 걱정되세요?", "학생 입장에서는 누구를 먼저 생각해야 할까요?"]


def score(service, rid, uid):
    return service.repository.read(rid)["participants"][uid]["score"]


def test_only_a_question_that_asks_a_suggested_one_loses_its_point(game):
    service, _ = game
    service.hinter = lambda *args: HINTS
    rid, uids = in_event(service)
    service.hint(rid, uids[0])
    # Read out (with a word changed by speech-to-text): no point.
    copied = ask(service, rid, uids[0], "학부모 입장에서는 이번 일을 어떻게 보시나요?")
    assert copied["hinted"] and copied["asked"]
    assert score(service, rid, uids[0])["question"] == 0
    # Their own question still earns its point.
    own = ask(service, rid, uids[0], "휴대폰을 걷으면 급한 연락은 어떻게 하나요?")
    assert not own.get("hinted")
    assert score(service, rid, uids[0])["question"] == 1
    ask(service, rid, uids[0], "그건 규칙을 먼저 정하면 돼요.", kind="answer")
    assert score(service, rid, uids[0])["answer"] == 1
    # Someone who did not open them is never judged against them.
    assert not ask(service, rid, uids[1], "학부모 입장에서는 이번 일을 어떻게 보세요?").get("hinted")


def test_the_ai_check_decides_with_the_suggested_questions_in_view(game):
    service, _ = game
    service.hinter = lambda *args: HINTS
    rid, uids = in_event(service)
    seen = []

    class Judge:
        def review(self, text, about=None):
            seen.append(about)
            return Verdict("ok", "ai", question=True, relevant=True, from_hint=text.startswith("그대로"))

    service.moderator = Judge()
    ask(service, rid, uids[0], "남의 질문은요?")
    assert "추천 질문" not in seen[-1]  # Not opened yet.
    service.hint(rid, uids[0])
    assert ask(service, rid, uids[0], "그대로 읽은 질문인가요?")["hinted"]
    assert seen[-1]["추천 질문"] == HINTS
    assert not ask(service, rid, uids[0], "제가 생각한 질문인가요?").get("hinted")


def test_the_teacher_can_overrule_the_check(game):
    service, _ = game
    service.hinter = lambda *args: HINTS
    rid, uids = in_event(service)
    service.hint(rid, uids[0])
    line = ask(service, rid, uids[0], "학부모 입장에서는 이번 일을 어떻게 보세요?")
    assert line["hinted"]
    service.action(rid, TEACHER, "line-hinted", {"lineId": line["id"], "hinted": False})
    assert score(service, rid, uids[0])["question"] == 1
    other = ask(service, rid, uids[0], "휴대폰을 걷으면 급한 연락은 어떻게 하나요?")
    service.action(rid, TEACHER, "line-hinted", {"lineId": other["id"], "hinted": True})
    assert score(service, rid, uids[0])["question"] == 1
    with pytest.raises(HTTPException):
        service.action(rid, uids[0], "line-hinted", {"lineId": other["id"], "hinted": False})


@pytest.mark.parametrize("said, expected", [
    ("학부모 입장에서는 이번 일을 어떻게 보세요?", True),
    ("음 학부모 입장에서는 이번 일을 어떻게 보세요", True),
    ("학부모 입장에선 이번 일을 어떻게 보시나요?", True),
    # Built on with their own thought: their own question, as the AI is told too.
    ("교사 입장에서는 어떤 점이 걱정되세요? 저는 수업 시간이 줄어드는 게 걱정인데 그 부분은 어떻게 생각하세요?", False),
    ("휴대폰을 걷으면 급한 연락은 어떻게 하나요?", False),
    ("학부모님은 아이들이 밤늦게 휴대폰을 쓰는 걸 막고 싶으신가요?", False),
    ("네?", False),
])
def test_similar_to_hint(said, expected):
    assert similar_to_hint(said, HINTS) is expected


def test_a_switcher_hint_never_sees_the_event(game):
    service, _ = game
    events = {}
    service.hinter = lambda topic, role, event, lines: events.setdefault(len(events), event) and [] or ["이번 일은 어떻게 보세요?"]
    rid, uids = in_event(service, count=8, switchers=2)
    state = service.repository.read(rid)
    switcher = next(u for u in uids if state["privatePlayers"][u]["isSwitcher"])
    other = next(u for u in uids if not state["privatePlayers"][u]["isSwitcher"])
    service.hint(rid, switcher)
    service.hint(rid, other)
    assert events[0] is None
    assert events[1]["title"] == state["eventCard"]["title"]
    title = state["eventCard"]["title"]
    doc = projections(service.repository.read(rid))[f"privatePlayers/{switcher}"]
    assert title not in json.dumps(doc, ensure_ascii=False)


def test_without_the_ai_the_topic_examples_are_used(game):
    service, _ = game

    def down(*args):
        raise AIUnavailable("no AI")

    service.hinter = down
    rid, uids = in_event(service)
    hints = service.hint(rid, uids[0])["me"]["hints"]
    assert hints["source"] == "example" and len(hints["questions"]) == 3
    assert set(hints["questions"]) <= set(service.repository.read(rid)["room"]["topic"]["questionPrompts"])
    # The penalty stands even though the AI failed.
    assert service.repository.read(rid)["privatePlayers"][uids[0]]["hintAt"]


def test_hints_only_in_the_event_phase_and_only_for_students(game):
    service, _ = game
    service.hinter = lambda *args: ["질문?"]
    rid, uids = started_room(service)
    to_phase(service, rid, "statement")
    with pytest.raises(HTTPException) as error:
        service.hint(rid, uids[0])
    assert error.value.status_code == 409
    assert "hintAt" not in service.repository.read(rid)["privatePlayers"][uids[0]]
    to_phase(service, rid, "event")
    with pytest.raises(HTTPException) as error:
        service.hint(rid, TEACHER)
    assert error.value.status_code == 403


def test_build_hints_keeps_three_clean_questions_and_leaves_the_event_out_for_a_switcher():
    topic = {"title": "주제", "roles": [{"id": "a", "name": "학생", "goal": "목표", "concerns": ["걱정"]}], "questionPrompts": []}
    prompts = []

    def ai(prompt, **kwargs):
        prompts.append(prompt)
        return {"questions": ["학생은 어떻게 생각해요?", "", "학생은 어떻게 생각해요?", "너 진짜 바보야?", "선생님은요?", "학부모님은요?", "네 번째?"]}

    assert build_hints(topic, topic["roles"][0], None, [{"roleId": "a", "kind": "statement", "text": "말"}], ai_call=ai) == ["학생은 어떻게 생각해요?", "선생님은요?", "학부모님은요?"]
    assert "사건 카드를 읽지 못했습니다" in prompts[0] and "(이 학생은 모름)" in prompts[0]
    build_hints(topic, topic["roles"][0], {"title": "비밀 사건", "description": "내용"}, [], ai_call=ai)
    assert "비밀 사건" in prompts[1]


def test_example_hints_rotate_by_seat():
    topic = {"questionPrompts": ["1", "2", "3", "4"]}
    assert example_hints(topic, 0) == ["1", "2", "3"]
    assert example_hints(topic, 3) == ["4", "1", "2"]
