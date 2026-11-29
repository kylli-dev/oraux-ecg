"""
Règles de robustesse des mots de passe — appliquées partout où un mot de passe est choisi
(changement, réinitialisation, comptes admin) et respectées par les mots de passe générés.

Règles : au moins 8 caractères, 1 majuscule, 1 minuscule, 1 caractère spécial.
Les mots de passe déjà enregistrés restent valables à la connexion : la règle ne s'applique
qu'au moment d'en choisir un nouveau.
"""
from __future__ import annotations

import secrets

from fastapi import HTTPException

LONGUEUR_MIN = 8


def _est_special(c: str) -> bool:
    return not c.isalnum() and not c.isspace()


def problemes(mot_de_passe: str) -> list[str]:
    """Liste des règles non respectées (vide si le mot de passe est valide)."""
    p = mot_de_passe or ""
    manque = []
    if len(p) < LONGUEUR_MIN:
        manque.append(f"au moins {LONGUEUR_MIN} caractères")
    if not any(c.isupper() for c in p):
        manque.append("une majuscule")
    if not any(c.islower() for c in p):
        manque.append("une minuscule")
    if not any(_est_special(c) for c in p):
        manque.append("un caractère spécial")
    return manque


def verifier(mot_de_passe: str) -> None:
    """Lève une erreur 422 au message lisible si le mot de passe ne respecte pas les règles."""
    manque = problemes(mot_de_passe)
    if manque:
        raise HTTPException(
            status_code=422,
            detail="Le mot de passe doit contenir " + ", ".join(manque) + ".",
        )


# Sans caractères ambigus (0/O, 1/l/I) : ces mots de passe sont lus dans un email puis recopiés
_MAJ = "ABCDEFGHJKLMNPQRSTUVWXYZ"
_MIN = "abcdefghijkmnopqrstuvwxyz"
_CHIF = "23456789"
_SPEC = "!@#$%&*?-+=_"


def generer(longueur: int = 12) -> str:
    """Mot de passe provisoire aléatoire qui respecte les règles (majuscule, minuscule, chiffre, spécial)."""
    rng = secrets.SystemRandom()
    obligatoires = [rng.choice(_MAJ), rng.choice(_MIN), rng.choice(_CHIF), rng.choice(_SPEC)]
    tous = _MAJ + _MIN + _CHIF + _SPEC
    reste = [rng.choice(tous) for _ in range(max(longueur, LONGUEUR_MIN) - len(obligatoires))]
    caracteres = obligatoires + reste
    rng.shuffle(caracteres)
    return "".join(caracteres)
