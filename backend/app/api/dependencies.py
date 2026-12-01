from fastapi import Depends

from app.core.firebase import firestore_client
from app.repositories.rooms import FirestoreRoomRepository
from app.services.classes import ClassService
from app.services.game import GameService


def game_service():
    return GameService(FirestoreRoomRepository(firestore_client()))


def class_service(game: GameService = Depends(game_service)):
    return ClassService(game)
