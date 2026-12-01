"""One lesson, several groups at once.

A class is a thin layer over game rooms: every group (모둠) is an ordinary room with its own lobby,
clock, microphone and record, so groups never wait for each other and one group's microphone never
blocks another's. The class only remembers which rooms belong together, gives the students one code
to join, and lets the teacher send the same control (videos, start, pause, resume, end) to every group.
"""
import secrets
import uuid
from concurrent.futures import ThreadPoolExecutor

from fastapi import HTTPException

from app.repositories.topics import load_game_config

CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def group_name(index: int) -> str:
    return f"{index + 1}모둠"


class ClassService:
    def __init__(self, game):
        self.game = game
        self.repository = game.repository

    def create(self, uid, data):
        now = self.game.clock()
        bounds = load_game_config()["groups"]
        count = data["groups"]
        if not bounds["min"] <= count <= bounds["max"]:
            raise HTTPException(422, f"모둠은 {bounds['min']}~{bounds['max']}개로 만들 수 있어요.")
        # Every group plays the same topic (a random one is drawn once for the whole class).
        topic = self.game._choose_topic(data, current=None)
        class_id = uuid.uuid4().hex
        code = "".join(secrets.choice(CODE_ALPHABET) for _ in range(6))
        settings = {k: v for k, v in data.items() if k != "groups"}
        rooms = [self.game.new_state(uid, settings, now, topic, group={"classId": class_id, "classCode": code, "index": i, "name": group_name(i)}) for i in range(count)]
        record = {
            "classId": class_id, "code": code, "hostUid": uid, "topicId": topic["topicId"], "title": topic["title"],
            "groups": [{"index": i, "name": group_name(i), "roomId": s["room"]["roomId"], "code": s["room"]["code"]} for i, s in enumerate(rooms)],
            "createdAt": now,
        }
        self.repository.create_class(record, rooms, uid, now)
        return self.read(class_id, uid)

    def read(self, class_id, uid):
        record = self.repository.read_class(class_id)
        if record["hostUid"] != uid:
            raise HTTPException(403, "이 수업을 만든 선생님만 볼 수 있어요.")
        return {"class": record, "groups": [self._summary(g, uid) for g in record["groups"]], "serverNow": self.game.clock()}

    def lookup(self, uid, code):
        """What a student sees after typing the class code: the groups, how full each is, and theirs if they joined."""
        record = self.repository.read_class(self.repository.resolve_class(code))
        groups = [self._summary(g, uid) for g in record["groups"]]
        mine = next((g["index"] for g in groups if g["mine"]), None)
        return {"classId": record["classId"], "title": record["title"], "groups": [{k: g[k] for k in ("index", "name", "count", "max", "phase")} for g in groups], "joined": mine}

    def join(self, uid, data):
        record = self.repository.read_class(self.repository.resolve_class(data["code"]))
        if uid == record["hostUid"]:
            raise HTTPException(409, "선생님 계정으로는 학생으로 입장할 수 없어요. 다른 기기나 브라우저에서 입장해 주세요.")
        nickname = data["nickname"].strip()
        states = [(g, self.repository.read(g["roomId"])) for g in record["groups"]]
        # Back in the same group after a reload or a dropped connection, whatever group was asked for.
        for group, state in states:
            if uid in state["participants"]:
                return self.game.join(uid, {"nickname": nickname, "code": group["code"]})
        # Names are unique across the class, so the teacher's overview never shows two of the same.
        if any(p["nickname"] == nickname for _, state in states for p in state["participants"].values()):
            raise HTTPException(409, "같은 이름이 이미 들어와 있어요. 구분할 수 있게 적어 주세요. (예: 김민준2)")
        wanted = data.get("group")
        if wanted is not None:
            if wanted >= len(states):
                raise HTTPException(404, "없는 모둠이에요. 모둠 번호를 다시 확인해 주세요.")
            return self.game.join(uid, {"nickname": nickname, "code": states[wanted][0]["code"]})
        # No group asked for: the emptiest group still in its lobby. A whole class presses 입장 at
        # the same moment and every one of them sees the same counts, so ties are broken at random:
        # otherwise all of them would pile into 1모둠's transaction at once. Two students racing for
        # the last seat are settled by the room's own transaction; the loser tries the next group.
        open_groups = sorted(
            (s for s in states if s[1]["room"]["phase"] == "lobby" and len(s[1]["participants"]) < s[1]["room"]["maxStudents"]),
            key=lambda s: (len(s[1]["participants"]), secrets.randbelow(1 << 30)),
        )
        if not open_groups:
            raise HTTPException(409, "들어갈 수 있는 모둠이 없어요. 모든 모둠이 가득 찼거나 이미 시작했어요.")
        last = None
        for group, _ in open_groups:
            try:
                return self.game.join(uid, {"nickname": nickname, "code": group["code"]})
            except HTTPException as exc:
                if exc.status_code != 409:
                    raise
                last = exc
        raise last

    def move(self, uid, data):
        """Before the game a student fixes their name or moves to another group of the same class."""
        record = self.repository.read_class(self.repository.resolve_class(data["code"]))
        nickname = data["nickname"].strip()
        states = [(g, self.repository.read(g["roomId"])) for g in record["groups"]]
        current = next(((g, s) for g, s in states if uid in s["participants"]), None)
        if current is None:
            raise HTTPException(404, "아직 모둠에 들어가지 않았어요. 수업 코드로 먼저 입장해 주세요.")
        group, state = current
        if state["room"]["phase"] != "lobby":
            raise HTTPException(409, "게임이 시작된 뒤에는 이름이나 모둠을 바꿀 수 없어요.")
        target = data["group"]
        if target >= len(states):
            raise HTTPException(404, "없는 모둠이에요. 모둠 번호를 다시 확인해 주세요.")
        # Names stay unique across the class, as when joining.
        taken = {p["nickname"] for g, s in states if g["index"] != target for other, p in s["participants"].items() if other != uid}
        if target == group["index"]:
            return self.game.rename(group["roomId"], uid, nickname, taken)
        if nickname in taken:
            raise HTTPException(409, "같은 이름이 이미 들어와 있어요. 구분할 수 있게 적어 주세요. (예: 김민준2)")
        # Into the new group first: if it is full or has started, the student stays where they were.
        moved = self.game.join(uid, {"nickname": nickname, "code": states[target][0]["code"]})
        try:
            self.game.leave(group["roomId"], uid)
        except HTTPException:
            # The old group started in the meantime: undo, so nobody sits in two groups.
            self.game.leave(states[target][0]["roomId"], uid)
            raise
        return moved

    def action(self, class_id, uid, data):
        """One control, every group. Each group answers for itself: a group that is not ready to start
        (or already finished) reports why, and the others go on."""
        record = self.repository.read_class(class_id)
        if record["hostUid"] != uid:
            raise HTTPException(403, "선생님만 할 수 있는 진행 기능이에요.")
        name = data["action"]
        payload = {"step": data["step"], "at": data.get("at"), "paused": data.get("paused", False)} if name == "intro" else {}

        def run(group):
            try:
                self.game.action(group["roomId"], uid, name, payload)
                return {"index": group["index"], "name": group["name"], "ok": True}
            except HTTPException as exc:
                detail = exc.detail if isinstance(exc.detail, str) else str(exc.detail)
                return {"index": group["index"], "name": group["name"], "ok": False, "error": detail}

        # Groups are separate rooms (separate transactions), so they can be sent side by side.
        with ThreadPoolExecutor(max_workers=min(8, len(record["groups"]))) as pool:
            results = list(pool.map(run, record["groups"]))
        return {**self.read(class_id, uid), "results": results}

    def _summary(self, group, uid):
        state = self.repository.read(group["roomId"])
        room = state["room"]
        return {
            "index": group["index"], "name": group["name"], "roomId": group["roomId"], "code": group["code"],
            "phase": room["phase"], "count": len(state["participants"]), "max": room["maxStudents"],
            "mine": uid in state["participants"],
        }
