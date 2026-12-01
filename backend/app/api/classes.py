from typing import Annotated

from fastapi import APIRouter, Depends, Path

from app.api.dependencies import class_service
from app.core.auth import current_teacher, current_uid
from app.models.requests import ClassAction, CreateClass, JoinClass, LookupClass, MoveClass
from app.services.classes import ClassService

router = APIRouter(prefix="/api/classes", tags=["classes"])
ClassId = Annotated[str, Path(pattern=r"^[a-f0-9]{32}$")]


@router.post("")
def create(data: CreateClass, uid: str = Depends(current_teacher), service: ClassService = Depends(class_service)):
    """A lesson with several groups. Every group is its own game room; students join with one class code."""
    return service.create(uid, data.model_dump())


@router.post("/lookup")
def lookup(data: LookupClass, uid: str = Depends(current_uid), service: ClassService = Depends(class_service)):
    return service.lookup(uid, data.code)


@router.post("/join")
def join(data: JoinClass, uid: str = Depends(current_uid), service: ClassService = Depends(class_service)):
    return service.join(uid, data.model_dump())


@router.post("/move")
def move(data: MoveClass, uid: str = Depends(current_uid), service: ClassService = Depends(class_service)):
    """Before the game: fix my name or move to another group."""
    return service.move(uid, data.model_dump())


@router.get("/{class_id}")
def read(class_id: ClassId, uid: str = Depends(current_uid), service: ClassService = Depends(class_service)):
    return service.read(class_id, uid)


@router.post("/{class_id}/action")
def action(class_id: ClassId, data: ClassAction, uid: str = Depends(current_uid), service: ClassService = Depends(class_service)):
    return service.action(class_id, uid, data.model_dump())
