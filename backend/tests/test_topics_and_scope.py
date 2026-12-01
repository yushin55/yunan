"""Reviewed topic data and the removal of the previous design's features."""
from app.main import app
from app.repositories.topics import OWN_ROLE_TOPICS, load_game_config, load_topics, own_role_names, public_topic
from app.services.phase_engine import PHASES

EXPECTED_TITLES = [
    "수업 중 학생의 스마트폰 사용을 제한해야 할까?",
    "학교 과제에 생성형 AI 사용을 허용해야 할까?",
    "학교 내 CCTV 설치 범위를 확대해야 할까?",
    "교복 착용을 학생 자율에 맡겨야 할까?",
    "학교 급식의 잔반을 줄이기 위한 규칙을 도입해야 할까?",
    "청소년의 대중교통 요금을 더 지원해야 할까?",
    "자연을 개발해야 할까, 보존해야 할까?",
]
COUNT = len(EXPECTED_TITLES)


def test_reviewed_topics_with_distinct_roles_events_and_questions():
    topics = load_topics()
    assert [t["title"] for t in topics] == EXPECTED_TITLES
    role_names, events, prompts = set(), set(), set()
    for topic in topics:
        assert topic["status"] == "editorial_reviewed" and topic["situation"]
        assert len(topic["roles"]) >= 4
        for role in topic["roles"]:
            assert role["intro"] and role["goal"] and role["concerns"]
            assert "stance" not in role  # Roles are stakeholders, not pro/con labels.
        assert topic["events"] and topic["questionPrompts"] and topic["teacherGuide"]["tips"]
        role_names.add(tuple(r["name"] for r in topic["roles"]))
        events.update(e["description"] for e in topic["events"])
        prompts.add(tuple(topic["questionPrompts"]))
    assert len(role_names) == len(events) == len(prompts) == COUNT


def test_every_topic_has_a_sourced_issue_briefing():
    for topic in load_topics():
        briefing = topic["briefing"]
        closing = briefing["scenes"][-1]["lines"]
        assert len(briefing["scenes"]) >= 3 and closing[0] == "오늘의 질문입니다." and closing[1].endswith("?")
        # The seorak topic's card asks the broad question; its briefing closes on the concrete case (the cable car).
        assert closing[1] == topic["title"] or topic["topicId"] == "seorak_cablecar"
        ids = {s["id"] for s in briefing["sources"]}
        assert all(s["url"].startswith("https://") for s in briefing["sources"])
        assert all(set(scene.get("sourceIds", [])) <= ids for scene in briefing["scenes"])
        assert any(scene.get("sourceIds") for scene in briefing["scenes"])


def test_public_topic_hides_event_cards_and_teacher_guide(client):
    api, _ = client
    body = api.get("/api/topics").json()
    assert len(body["topics"]) == COUNT
    assert body["config"]["minStudents"] == 4 and body["config"]["maxStudents"] == 8
    for topic in body["topics"]:
        names = [r["name"] for r in topic["roles"]]
        assert len(names) == len(set(names)) == 4
        assert "events" not in topic and "teacherGuide" not in topic
        if topic["topicId"] in OWN_ROLE_TOPICS:
            continue
        # Student, teacher and parent in every other topic, and one role of the topic's own.
        assert names[:3] == ["학생", "교사", "학부모"]
        assert not any(word in names[3] for word in ("학생", "교사", "학부모"))  # Never another of the same three.
    own = [name for t in load_topics() for name in own_role_names(t)]
    assert len(own) == len(set(own)) == COUNT + 3  # The topic's own roles never repeat between topics.
    assert public_topic(load_topics()[0])["roles"][0].keys() == {"id", "name", "intro", "goal", "concerns"}


def test_only_the_seorak_topic_has_its_own_four_roles():
    assert OWN_ROLE_TOPICS == {"seorak_cablecar"}
    seorak = next(t for t in load_topics() if t["topicId"] == "seorak_cablecar")
    assert [r["name"] for r in seorak["roles"]] == ["정부 및 지자체", "미래 세대", "환경단체", "지역 주민"]
    assert seorak["shortTitle"] == "환경윤리" and seorak["briefing"]["headline"] == "자연 보존과 개발"


def test_phases_end_at_reveal_without_real_opinion_steps():
    assert PHASES == ["lobby", "role", "statement", "event", "deduce", "vote", "reveal", "ended"]
    assert set(load_game_config()["phaseSeconds"]) == {"role", "statement", "event", "deduce", "vote"}


def test_default_times_leave_room_to_talk():
    config = load_game_config()
    assert config["phaseSeconds"]["statement"] == 60 and config["phaseSeconds"]["deduce"] == 180
    assert config["qaSeconds"] == 180 and config["micSeconds"] == 60


# Deliberate exceptions: teacher-only AI drafts of each student's 수행평가 report after the reveal, and
# suggested questions a student opens on purpose in the event phase (their questions then earn no points,
# and the teacher sees it).
ALLOWED = {"/api/rooms/{room_id}/student-report", "/api/rooms/{room_id}/hint", "/api/rooms/{room_id}/line-hinted"}


def test_removed_features_have_no_api():
    paths = " ".join(p for p in app.openapi()["paths"] if p not in ALLOWED)
    for removed in ("initial-position", "reflection", "rating", "guess", "react", "review-done", "report", "assist", "coach", "tone", "hint", "score", "claim", "scenario", "statement", "messages"):
        assert removed not in paths, removed
