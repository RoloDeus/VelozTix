import hmac
import json
import os
import secrets
import time
from contextlib import asynccontextmanager
from typing import Literal, Union

import joblib
import numpy as np
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
MODEL_PATH = os.path.join(BASE_DIR, 'artifacts', 'veloz_ai_model.joblib')
METADATA_PATH = os.path.join(BASE_DIR, 'artifacts', 'model_metadata.json')

state = {
    'model': None,
    'model_version': '1.0.0',
    'internal_token': '',
}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Author's anti-vibecoding note: fail-closed en producción si falta AI_INTERNAL_TOKEN; token efímero en memoria para dev/test
    node_env = os.environ.get('NODE_ENV', 'development').lower()
    env_token = os.environ.get('AI_INTERNAL_TOKEN', '').strip()
    if node_env == 'production' and not env_token:
        raise RuntimeError('AI_INTERNAL_TOKEN is required in production (fail-closed).')
    state['internal_token'] = env_token or secrets.token_hex(24)

    if os.path.exists(MODEL_PATH):
        model = joblib.load(MODEL_PATH)
        # Warm-up en memoria para eliminar latencia fría en el primer request
        dummy = np.array([[12000.0, 50.0, 4500.0, 130.0, 0.25, 0.0, 0.0, 1.0]], dtype=np.float64)
        _ = model.predict_proba(dummy)
        state['model'] = model

    if os.path.exists(METADATA_PATH):
        with open(METADATA_PATH, 'r', encoding='utf-8') as f:
            meta = json.load(f)
            state['model_version'] = str(meta.get('model_version', '1.0.0'))

    yield
    state['model'] = None
    state['internal_token'] = ''


app = FastAPI(
    title='VelozTix Behavioral AI Inference Service',
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
    lifespan=lifespan,
)


class EvaluateRequest(BaseModel):
    customer_hash: str = Field(..., min_length=1, max_length=128)
    dwell_time: float = Field(..., ge=0)
    scroll_depth: float = Field(..., ge=0, le=100)
    checkout_fill_time_ms: float = Field(..., ge=0)
    avg_flight_time_ms: float = Field(..., ge=0)
    cursor_linearity_index: float = Field(..., ge=0, le=1)
    copy_paste_flag: Union[bool, int]
    tab_switch_count: int = Field(..., ge=0)
    ip_request_frequency_5m: int = Field(default=1, ge=0)


class EvaluateResponse(BaseModel):
    verdict: Literal['APPROVE', 'REJECT_BOT']
    risk_score: float
    profile_tag: Literal['FAN_DECIDIDO', 'COMPRADOR_INDECISO', 'RIESGO_MODERADO']
    inference_latency_ms: int
    model_version: str
    inference_engine: Literal['ml-random-forest']
    decision_mode: Literal['HYBRID_ML_POLICY_GUARD']


@app.get('/health')
def health():
    # Respuesta estricta sin rutas internas ni metadatos (STRIDE/OWASP Information Disclosure)
    return {
        'status': 'ok',
        'model_loaded': bool(state['model'] is not None),
    }


@app.post('/internal/v1/evaluate', response_model=EvaluateResponse)
def evaluate(
    payload: EvaluateRequest,
    x_internal_service_token: Union[str, None] = Header(default=None, alias='X-Internal-Service-Token'),
):
    expected_token = state.get('internal_token', '')
    if (
        not expected_token
        or not x_internal_service_token
        or not hmac.compare_digest(x_internal_service_token, expected_token)
    ):
        raise HTTPException(status_code=401, detail='Unauthorized')

    model = state.get('model')
    if model is None:
        raise HTTPException(status_code=503, detail='Model unavailable')

    t0 = time.perf_counter()

    features = np.array([[
        float(payload.dwell_time),
        float(payload.scroll_depth),
        float(payload.checkout_fill_time_ms),
        float(payload.avg_flight_time_ms),
        float(payload.cursor_linearity_index),
        1.0 if bool(payload.copy_paste_flag) else 0.0,
        float(payload.tab_switch_count),
        float(payload.ip_request_frequency_5m),
    ]], dtype=np.float64)

    probs = model.predict_proba(features)[0]
    p_fan = float(probs[0])
    p_indeciso = float(probs[1])
    p_bot = float(probs[2])

    is_bot = (
        p_bot >= 0.55
        or payload.checkout_fill_time_ms < 800
        or (bool(payload.copy_paste_flag) and payload.cursor_linearity_index > 0.8)
    )

    verdict: Literal['APPROVE', 'REJECT_BOT'] = 'REJECT_BOT' if is_bot else 'APPROVE'
    risk_score = round(min(0.99, max(0.02, p_bot)), 4)
    if is_bot:
        risk_score = max(0.92, risk_score)

    if is_bot or p_bot >= 0.35:
        profile_tag: Literal['FAN_DECIDIDO', 'COMPRADOR_INDECISO', 'RIESGO_MODERADO'] = 'RIESGO_MODERADO'
    elif p_indeciso >= p_fan:
        profile_tag = 'COMPRADOR_INDECISO'
    else:
        profile_tag = 'FAN_DECIDIDO'

    latency_ms = max(1, round((time.perf_counter() - t0) * 1000))

    return EvaluateResponse(
        verdict=verdict,
        risk_score=risk_score,
        profile_tag=profile_tag,
        inference_latency_ms=latency_ms,
        model_version=state['model_version'],
        inference_engine='ml-random-forest',
        decision_mode='HYBRID_ML_POLICY_GUARD',
    )
