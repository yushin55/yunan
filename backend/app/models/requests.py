from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

ShortId = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")]
# A person's account id. Usually plain letters and digits, but `kakao:<id>` on a device where someone signed in with Kakao.
Uid = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_:.@-]+$")]
Seconds = Annotated[int, Field(ge=20, le=900)]
MicSeconds = Annotated[int, Field(ge=10, le=120)]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class PhaseSeconds(Input):
    role: Seconds | None = None
    statement: Seconds | None = None
    event: Seconds | None = None
    rebuttal: Seconds | None = None  # No longer a phase; accepted and ignored so older screens still save.
    deduce: Seconds | None = None
    vote: Seconds | None = None


class Settings(Input):
    topicId: ShortId | None = None
    randomTopic: bool = False
    switcherCount: Literal[1, 2] | None = None
    phaseSeconds: PhaseSeconds | None = None
    micSeconds: MicSeconds | None = None
    # "voice": the speaker's microphone is transcribed. "typed": nobody's microphone is recorded and the
    # speaker writes down what they said (for classrooms where several groups' voices run together).
    capture: Literal["voice", "typed"] | None = None

    @model_validator(mode="after")
    def one_topic_choice(self):
        if self.topicId and self.randomTopic:
            raise ValueError("주제를 직접 고르거나 무작위 중 하나만 선택해 주세요.")
        return self


class CreateRoom(Settings):
    @model_validator(mode="after")
    def topic_required(self):
        if not self.topicId and not self.randomTopic:
            raise ValueError("주제를 고르거나 무작위 주제를 선택해 주세요.")
        return self


class CreateClass(CreateRoom):
    """One lesson, several groups: every group is its own game room with the same topic and settings."""
    groups: int = Field(ge=2, le=8)


class JoinClass(Input):
    nickname: str = Field(min_length=1, max_length=12)
    code: str = Field(pattern=r"^[A-Za-z0-9]{6}$")
    # The group the student sits in (0-based). Left out, the server seats them in the emptiest group.
    group: int | None = Field(default=None, ge=0, le=7)


class MoveClass(Input):
    """Before the game: a student's new name, and the group they belong in (the same one to only rename)."""
    nickname: str = Field(min_length=1, max_length=12)
    code: str = Field(pattern=r"^[A-Za-z0-9]{6}$")
    group: int = Field(ge=0, le=7)


class Rename(Input):
    nickname: str = Field(min_length=1, max_length=12)


class LookupClass(Input):
    code: str = Field(pattern=r"^[A-Za-z0-9]{6}$")


class ClassAction(Input):
    """The same teacher control sent to every group at once. Each group still keeps its own clock."""
    action: Literal["intro", "start", "pause", "resume", "end"]
    step: Literal["waiting", "briefing", "rules", "roles"] | None = None
    # As in Intro: the teacher moved within the video that is playing.
    at: float | None = Field(default=None, ge=0, le=3600)
    paused: bool = False

    @model_validator(mode="after")
    def intro_step(self):
        if (self.action == "intro") != (self.step is not None):
            raise ValueError("영상 단계를 옮길 때만 step을 보내 주세요.")
        return self


class Intro(Input):
    """Where the whole class is before the game: waiting, a video, or picking roles.
    Without `at` the step starts from the top. With `at` the teacher moved within the video that is
    playing (seek, scene jump, skip, pause): every screen goes to that second, paused or playing."""
    step: Literal["waiting", "briefing", "rules", "roles"]
    at: float | None = Field(default=None, ge=0, le=3600)
    paused: bool = False

    @model_validator(mode="after")
    def video_only(self):
        if self.at is not None and self.step not in ("briefing", "rules"):
            raise ValueError("영상 단계에서만 재생 위치를 옮길 수 있어요.")
        return self


class JoinRoom(Input):
    nickname: str = Field(min_length=1, max_length=12)
    code: str = Field(pattern=r"^[A-Za-z0-9]{6}$")


class Preferences(Input):
    first: ShortId
    second: ShortId

    @model_validator(mode="after")
    def distinct(self):
        if self.first == self.second:
            raise ValueError("1순위와 2순위는 서로 다른 역할이어야 해요.")
        return self


class MicOn(Input):
    """Ask for the one microphone in the room. Z speaks for the phase, X answers."""
    kind: Literal["statement", "question", "rebuttal", "answer", "opinion"]


class Speech(Input):
    """One short stretch of the speaker's audio. It is transcribed and never stored."""
    audio: str = Field(min_length=1, max_length=2_000_000, pattern=r"^[A-Za-z0-9+/]+={0,2}$")
    mimeType: Literal["audio/wav"]
    phaseVersion: int = Field(ge=0)
    # Clips are sent side by side when the AI is slow; this keeps them in the order they were said.
    clip: int | None = Field(default=None, ge=0)


class LineAdd(Input):
    text: str = Field(min_length=1, max_length=400)
    phaseVersion: int | None = Field(default=None, ge=0)
    # Written down for this student instead of the current speaker; a statement joins their statement turn.
    targetUid: Uid | None = None
    kind: Literal["statement", "question", "answer", "opinion"] | None = None


class LineEdit(Input):
    lineId: ShortId
    text: str = Field(min_length=1, max_length=400)


class LineAsked(Input):
    lineId: ShortId
    asked: bool


class LineHinted(Input):
    lineId: ShortId
    hinted: bool


class LineDelete(Input):
    lineId: ShortId


class Speaker(Input):
    targetUid: Uid
    phaseVersion: int | None = Field(default=None, ge=0)


class Vote(Input):
    targets: list[Uid] = Field(min_length=1, max_length=2)

    @field_validator("targets")
    @classmethod
    def distinct(cls, value):
        if len(set(value)) != len(value):
            raise ValueError("서로 다른 후보를 골라 주세요.")
        return value


class Kick(Input):
    targetUid: Uid


class Extend(Input):
    seconds: int = Field(ge=10, le=300)


class Review(Input):
    entryId: ShortId
    decision: Literal["approve", "return"]


class Sync(Input):
    phaseVersion: int | None = Field(default=None, ge=0)


class Ready(Input):
    ready: bool = True


class Empty(Input):
    pass
