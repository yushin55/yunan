from typing import Annotated

from fastapi import APIRouter, Depends, Path

from app.api.dependencies import game_service
from app.core.auth import current_teacher, current_uid
from app.models.requests import CreateRoom, JoinRoom, Rename, Sync
from app.services.game import GameService

router = APIRouter(prefix="/api/rooms", tags=["rooms"])
RoomId = Annotated[str, Path(pattern=r"^[a-f0-9]{32}$")]


@router.post("")
def create(data: CreateRoom, uid: str = Depends(current_teacher), service: GameService = Depends(game_service)):
    """The creator, signed in with Google or Kakao, becomes the room's teacher. Students join anonymously."""
    return service.create(uid, data.model_dump())


@router.post("/join")
def join(data: JoinRoom, uid: str = Depends(current_uid), service: GameService = Depends(game_service)):
    return service.join(uid, data.model_dump())


@router.post("/{room_id}/rename")
def rename(room_id: RoomId, data: Rename, uid: str = Depends(current_uid), service: GameService = Depends(game_service)):
    """Before the game: a student fixes their own name."""
    return service.rename(room_id, uid, data.nickname)


@router.get("/{room_id}/me")
def me(room_id: RoomId, uid: str = Depends(current_uid), service: GameService = Depends(game_service)):
    return service.read(room_id, uid)


@router.post("/{room_id}/sync")
def sync(room_id: RoomId, data: Sync = Sync(), uid: str = Depends(current_uid), service: GameService = Depends(game_service)):
    return service.action(room_id, uid, "sync", data.model_dump())
