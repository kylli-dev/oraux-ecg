"""
Captcha Cloudflare Turnstile sur les pages de connexion et « mot de passe oublié ».

Configuration (Render) : TURNSTILE_SECRET_KEY — clé secrète du widget Turnstile
(https://dash.cloudflare.com → Turnstile). Côté Vercel : NEXT_PUBLIC_TURNSTILE_SITE_KEY.
Sans clé secrète, la vérification est désactivée (développement local).
"""
from __future__ import annotations

import json
import os
import urllib.parse
import urllib.request
from typing import Optional

from fastapi import HTTPException

TURNSTILE_SECRET_KEY = os.environ.get("TURNSTILE_SECRET_KEY", "")
_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"


def captcha_actif() -> bool:
    return bool(TURNSTILE_SECRET_KEY)


def verifier_captcha(jeton: Optional[str]) -> None:
    """Lève une erreur 400 si le jeton Turnstile est absent ou refusé (no-op sans clé configurée)."""
    if not TURNSTILE_SECRET_KEY:
        return
    if not jeton:
        raise HTTPException(status_code=400, detail="Veuillez valider la vérification anti-robot.")
    donnees = urllib.parse.urlencode({"secret": TURNSTILE_SECRET_KEY, "response": jeton[:2048]}).encode()
    try:
        with urllib.request.urlopen(urllib.request.Request(_URL, data=donnees, method="POST"), timeout=10) as r:
            resultat = json.loads(r.read().decode("utf-8"))
    except Exception as exc:
        # Cloudflare injoignable : on ne bloque pas toutes les connexions pour autant
        # (la limitation des tentatives reste active).
        print(f"[captcha] vérification impossible : {exc}", flush=True)
        return
    if not resultat.get("success"):
        print(f"[captcha] refusé : {resultat.get('error-codes')}", flush=True)
        raise HTTPException(status_code=400, detail="Vérification anti-robot échouée. Réessayez.")
