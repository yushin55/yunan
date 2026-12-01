import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parents[2] / ".env")


@dataclass(frozen=True)
class Settings:
    project_id: str = os.getenv("FIREBASE_PROJECT_ID", "demo-yunan")
    service_account: str = os.getenv("FIREBASE_SERVICE_ACCOUNT_JSON_BASE64", "")
    environment: str = os.getenv("ENVIRONMENT", "production")
    gemini_api_key: str = os.getenv("GEMINI_API_KEY", "")
    gemini_model: str = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite")
    # "gemini": Gemini API key. "vertex": Vertex AI Express Mode API key.
    ai_provider: str = os.getenv("AI_PROVIDER", "gemini")
    vertex_api_key: str = os.getenv("VERTEX_API_KEY", "")
    vertex_model: str = os.getenv("VERTEX_MODEL", "gemini-3.1-pro-preview")
    # "ai": rules + AI; when AI cannot answer, the teacher reviews. "rules": rules only (local development).
    moderation_mode: str = os.getenv("MODERATION_MODE", "ai")
    # Kakao Login for teachers: the app's REST API key and (if enabled in Kakao Developers) client secret.
    kakao_rest_api_key: str = os.getenv("KAKAO_REST_API_KEY", "")
    kakao_client_secret: str = os.getenv("KAKAO_CLIENT_SECRET", "")
    allowed_origins: tuple[str, ...] = tuple(
        x.strip() for x in os.getenv("ALLOWED_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173").split(",") if x.strip()
    )
    # Also allowed: every Vercel deployment of this app (production, preview and branch URLs change per
    # deploy), Firebase Hosting, and local dev on any port. Requests still need a Firebase ID token.
    allowed_origin_regex: str = os.getenv(
        "ALLOWED_ORIGIN_REGEX",
        r"https://[a-z0-9-]+\.vercel\.app|https://[a-z0-9-]+\.(web\.app|firebaseapp\.com)|http://(localhost|127\.0\.0\.1)(:\d+)?",
    )

    @property
    def development(self) -> bool:
        return self.environment == "development" and bool(os.getenv("FIRESTORE_EMULATOR_HOST"))


settings = Settings()

if settings.moderation_mode not in ("ai", "rules"):
    raise RuntimeError("MODERATION_MODE must be 'ai' or 'rules'")
if settings.ai_provider not in ("gemini", "vertex"):
    raise RuntimeError("AI_PROVIDER must be 'gemini' or 'vertex'")
if settings.moderation_mode == "rules" and settings.environment == "production":
    raise RuntimeError("MODERATION_MODE=rules is for local development only")
