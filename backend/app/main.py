import logging

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api import classes, game, login, rooms, topics
from app.core.config import settings

app = FastAPI(title="브릿지 — 역할 추리형 토론 수업", version="2.0.0")
log = logging.getLogger("bridge")


# Registered before CORS so it runs inside it: an unexpected error still gets CORS headers, and the browser
# shows its message instead of a bare "could not connect" network error.
@app.middleware("http")
async def catch_errors(request: Request, call_next):
    try:
        return await call_next(request)
    except Exception as exc:  # noqa: BLE001
        log.exception("unhandled error on %s %s", request.method, request.url.path)
        return JSONResponse(status_code=500, content={"detail": f"서버 오류가 났어요 ({type(exc).__name__}: {exc})"})


app.add_middleware(CORSMiddleware, allow_origins=list(settings.allowed_origins), allow_origin_regex=settings.allowed_origin_regex or None, allow_credentials=False, allow_methods=["GET", "POST"], allow_headers=["Authorization", "Content-Type"])
app.include_router(rooms.router)
app.include_router(classes.router)
app.include_router(game.router)
app.include_router(topics.router)
app.include_router(login.router)


@app.get("/health")
def health():
    return {"ok": True, "service": "bridge", "storage": "firestore", "version": "2.0.0", "moderation": settings.moderation_mode}
