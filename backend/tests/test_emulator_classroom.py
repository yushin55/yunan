"""A whole classroom against real Auth tokens and real Firestore transactions; run with RUN_EMULATOR_TESTS=1.

One teacher opens a class of four groups and 32 students press 입장 at the same moment, then keep
sending the heartbeat together, pick roles together, and four groups take their microphones at the
same moment. Nobody may be lost, refused for being busy (503) or seated in someone else's group, and
every request's time is reported so a slow step shows up. Transcription is a stand-in that reads the
group's name out of the "audio", so no external AI is called.
"""
import base64
import os
import random
import statistics
import time
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

from app.api.dependencies import class_service, game_service
from app.core.firebase import firestore_client
from app.main import app
from app.repositories.rooms import FirestoreRoomRepository
from app.services.classes import ClassService
from app.services.game import GameService
from app.services.moderation import Moderator
from test_emulator_integration import sign_up, teacher_sign_in

pytestmark = [pytest.mark.emulator, pytest.mark.skipif(os.getenv("RUN_EMULATOR_TESTS") != "1", reason="Firebase emulators are opt-in")]

STUDENTS = int(os.getenv("LOAD_STUDENTS", "32"))
GROUPS = int(os.getenv("LOAD_GROUPS", "4"))


def report(label, seconds):
    seconds = sorted(seconds)
    p95 = seconds[min(len(seconds) - 1, int(len(seconds) * 0.95))]
    print(f"\n{label}: {len(seconds)} requests, median {statistics.median(seconds) * 1000:.0f} ms, p95 {p95 * 1000:.0f} ms, slowest {seconds[-1] * 1000:.0f} ms")


def test_thirty_two_students_in_four_groups_at_once():
    db = firestore_client()
    service = GameService(
        FirestoreRoomRepository(db),
        moderator=Moderator(mode="rules"),
        rng=random.SystemRandom(),
        transcriber=lambda audio, mime: base64.b64decode(audio).decode() + " 질문입니다",
    )
    app.dependency_overrides[game_service] = lambda: service
    app.dependency_overrides[class_service] = lambda: ClassService(service)
    teacher, _ = teacher_sign_in()
    with ThreadPoolExecutor(max_workers=16) as pool:
        students = list(pool.map(lambda _: sign_up(), range(STUDENTS)))
    try:
        with TestClient(app) as api:
            def call(token, path, payload=None, status=200):
                """POST with a payload, GET without one; returns the body and how long it took."""
                started = time.perf_counter()
                headers = {"Authorization": "Bearer " + token}
                result = api.get(path, headers=headers) if payload is None else api.post(path, json=payload, headers=headers)
                assert result.status_code == status, (path, result.status_code, result.text)
                return result.json(), time.perf_counter() - started

            def everyone(make):
                """Every student at the same moment, as a class does when the teacher says "now"."""
                with ThreadPoolExecutor(max_workers=STUDENTS) as executor:
                    return list(executor.map(lambda i: make(i, students[i][0]), range(STUDENTS)))

            seconds = {"role": 300, "statement": 300, "event": 600, "deduce": 300, "vote": 300}
            made, _ = call(teacher, "/api/classes", {"topicId": "school_cctv", "groups": GROUPS, "phaseSeconds": seconds})
            record, code = made["class"], made["class"]["code"]
            class_id = record["classId"]

            # 1. Everyone types the class code and joins without choosing a group.
            looked = everyone(lambda i, token: call(token, "/api/classes/lookup", {"code": code}))
            report("수업 코드 확인", [t for _, t in looked])
            joined = everyone(lambda i, token: call(token, "/api/classes/join", {"nickname": f"학생{i:02d}", "code": code}))
            report("동시 입장", [t for _, t in joined])
            rooms = {g["roomId"]: g["index"] for g in record["groups"]}
            seated = {}
            for i, (body, _) in enumerate(joined):
                assert body["viewer"] == "student" and body["room"]["roomId"] in rooms
                seated[students[i][1]] = body["room"]["roomId"]
            counts = [sum(1 for rid in seated.values() if rid == g["roomId"]) for g in record["groups"]]
            assert sum(counts) == STUDENTS and max(counts) <= 8 and min(counts) >= 6, counts
            # What Firestore holds agrees with what each student was told.
            for g in record["groups"]:
                listed = {d.id for d in db.collection(f"rooms/{g['roomId']}/participants").stream()}
                assert listed == {uid for uid, rid in seated.items() if rid == g["roomId"]}

            # 2. A reload: everyone joins again and comes back to the same group.
            again = everyone(lambda i, token: call(token, "/api/classes/join", {"nickname": f"학생{i:02d}", "code": code}))
            assert all(body["room"]["roomId"] == seated[students[i][1]] for i, (body, _) in enumerate(again))

            # 3. The heartbeat every open screen sends, all at once.
            beats = everyone(lambda i, token: call(token, f"/api/rooms/{seated[students[i][1]]}/sync", {}))
            report("동시 연결 확인(heartbeat)", [t for _, t in beats])

            # 4. The teacher's overview, and the roles: one control, every group, then everyone picks together.
            board, took = call(teacher, f"/api/classes/{class_id}")
            report("선생님 전체 화면 불러오기", [took])
            assert [g["count"] for g in board["groups"]] == counts
            body, _ = call(teacher, f"/api/classes/{class_id}/action", {"action": "intro", "step": "roles"})
            assert all(r["ok"] for r in body["results"]), body["results"]
            roles = [r["id"] for r in made_topic_roles(db, record)]
            picks = everyone(lambda i, token: call(token, f"/api/rooms/{seated[students[i][1]]}/preferences", {"first": roles[i % 5], "second": roles[(i + 1) % 5]}))
            report("동시 역할 고르기", [t for _, t in picks])
            body, took = call(teacher, f"/api/classes/{class_id}/action", {"action": "start"})
            report("모든 모둠 시작", [took])
            assert all(r["ok"] for r in body["results"]), body["results"]

            # 5. Into the open floor in every group (the teacher moves each group on).
            for rid in rooms:
                for _ in range(20):
                    view, _ = call(teacher, f"/api/rooms/{rid}/sync", {})
                    if view["room"]["phase"] == "event":
                        break
                    call(teacher, f"/api/rooms/{rid}/next", {"phaseVersion": view["room"]["phaseVersion"]})
                assert view["room"]["phase"] == "event"
            everyone(lambda i, token: call(token, f"/api/rooms/{seated[students[i][1]]}/read-event", {}))

            # 6. Every group takes its own microphone at the same moment, while all screens keep syncing.
            first = {rid: next(i for i in range(STUDENTS) if seated[students[i][1]] == rid) for rid in rooms}
            with ThreadPoolExecutor(max_workers=GROUPS) as executor:
                taken = list(executor.map(lambda rid: call(students[first[rid]][0], f"/api/rooms/{rid}/mic-on", {"kind": "question"}), rooms))
            versions = {rid: body["room"]["floor"]["version"] for rid, (body, _) in zip(rooms, taken)}

            def speak(rid):
                name = record["groups"][rooms[rid]]["name"]
                audio = base64.b64encode(name.encode()).decode()
                return call(students[first[rid]][0], f"/api/rooms/{rid}/speech", {"audio": audio, "mimeType": "audio/wav", "phaseVersion": versions[rid]})

            with ThreadPoolExecutor(max_workers=STUDENTS + GROUPS) as executor:
                speeches = [executor.submit(speak, rid) for rid in rooms]
                syncs = [executor.submit(call, students[i][0], f"/api/rooms/{seated[students[i][1]]}/sync", {}) for i in range(STUDENTS)]
                spoken = [f.result() for f in speeches]
                [f.result() for f in syncs]
            report(f"{GROUPS}모둠 동시 발언 받아쓰기", [t for _, t in spoken])

            for rid, index in rooms.items():
                items = db.document(f"rooms/{rid}/publicRounds/transcript").get().to_dict()["items"]
                assert [(l["uid"], l["text"]) for l in items] == [(students[first[rid]][1], f"{index + 1}모둠 질문입니다")], items
                mine = db.document(f"rooms/{rid}/participants/{students[first[rid]][1]}").get().to_dict()
                assert (mine["points"], mine["spoke"]) == (1, 1)
    finally:
        app.dependency_overrides.clear()


def made_topic_roles(db, record):
    return db.document(f"rooms/{record['groups'][0]['roomId']}").get().to_dict()["topic"]["roles"]
