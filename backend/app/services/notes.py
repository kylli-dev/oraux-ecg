"""Règles communes de saisie des notes."""
from __future__ import annotations

from typing import Optional

from fastapi import HTTPException


def verifier_note(valeur: Optional[float], libelle: str = "La note") -> None:
    """
    Une note va de 0 à 20 et se saisit au centième près (deux décimales au plus).
    Elle n'est JAMAIS arrondie : une valeur plus précise est refusée, pour que la note
    enregistrée soit exactement celle saisie.
    """
    if valeur is None:
        return
    if not (0 <= valeur <= 20):
        raise HTTPException(status_code=422, detail=f"{libelle} doit être comprise entre 0 et 20")
    centiemes = valeur * 100
    if abs(centiemes - round(centiemes)) > 1e-6:
        raise HTTPException(
            status_code=422,
            detail=f"{libelle} ne peut pas avoir plus de deux décimales (au centième près, ex. 14,25)",
        )


# ── Traçabilité (Note.saisie_par / validee_par) ──────────────────────────────

AUTEUR_ADMIN = "Service des admissions"


def auteur_examinateur(ex) -> str:
    """« Prénom Nom » de l'examinateur, enregistré comme auteur de la saisie / validation."""
    return f"{ex.prenom or ''} {ex.nom or ''}".strip() or f"Examinateur n°{ex.id}"


def maintenant_utc():
    """Horodatage des saisies : UTC naïf, comme les autres colonnes TIMESTAMP."""
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).replace(tzinfo=None)


def iso_utc(d):
    from datetime import timezone
    return d.replace(tzinfo=timezone.utc).isoformat() if d else None
